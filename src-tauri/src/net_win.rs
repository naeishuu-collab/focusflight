//! HTTPS GET through WinHTTP: the system's own TLS, proxies and certificates.

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::Mutex;

use windows::Win32::Networking::WinHttp::*;
use windows::core::{HSTRING, PCWSTR, w};

use super::{Failure, Got, LARGEST, keep};

/// A handle that closes itself.
struct Handle(*mut c_void);
// WinHTTP handles may be used from any thread.
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = WinHttpCloseHandle(self.0);
        }
    }
}
impl Handle {
    fn new(h: *mut c_void) -> Result<Self, Failure> {
        if h.is_null() {
            Err(Failure::Away)
        } else {
            Ok(Self(h))
        }
    }
}

/// Connections are kept per host, so many small tiles share one line.
#[derive(Default)]
#[allow(clippy::type_complexity)]
pub struct Net(Mutex<Option<(HashMap<String, std::sync::Arc<Handle>>, Handle)>>);

impl Net {
    fn host(&self, host: &str) -> Result<std::sync::Arc<Handle>, Failure> {
        let mut all = self.0.lock().unwrap();
        if all.is_none() {
            let s = Handle::new(unsafe {
                WinHttpOpen(
                    w!("tile-client/1.0"),
                    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                    PCWSTR::null(),
                    PCWSTR::null(),
                    0,
                )
            })?;
            unsafe {
                let _ = WinHttpSetTimeouts(s.0, 8_000, 8_000, 8_000, 15_000);
                let two = WINHTTP_PROTOCOL_FLAG_HTTP2.to_ne_bytes();
                let _ = WinHttpSetOption(Some(s.0), WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL, Some(&two));
            }
            *all = Some((HashMap::new(), s));
        }
        let (hosts, session) = all.as_mut().unwrap();
        if let Some(h) = hosts.get(host) {
            return Ok(h.clone());
        }
        let h = Handle::new(unsafe { WinHttpConnect(session.0, &HSTRING::from(host), 443, 0) })?;
        let h = std::sync::Arc::new(h);
        hosts.insert(host.into(), h.clone());
        Ok(h)
    }

    pub fn fetch(&self, host: &str, path: &str) -> Result<Got, Failure> {
        let line = self.host(host)?;
        unsafe {
            let r = Handle::new(WinHttpOpenRequest(
                line.0,
                w!("GET"),
                &HSTRING::from(format!("/{path}")),
                PCWSTR::null(),
                PCWSTR::null(),
                std::ptr::null(),
                WINHTTP_FLAG_SECURE,
            ))?;
            WinHttpSendRequest(r.0, None, None, 0, 0, 0).map_err(|_| Failure::Away)?;
            WinHttpReceiveResponse(r.0, std::ptr::null_mut()).map_err(|_| Failure::Away)?;
            let (mut status, mut size) = (0u32, 4u32);
            WinHttpQueryHeaders(
                r.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                PCWSTR::null(),
                Some(&mut status as *mut u32 as *mut c_void),
                &mut size,
                std::ptr::null_mut(),
            )
            .map_err(|_| Failure::Away)?;
            match status {
                200 => {}
                204 | 404 | 410 => return Err(Failure::None),
                _ => return Err(Failure::Away),
            }
            let (mut text, mut size) = ([0u16; 256], 512u32);
            let told = WinHttpQueryHeaders(
                r.0,
                WINHTTP_QUERY_CACHE_CONTROL,
                PCWSTR::null(),
                Some(text.as_mut_ptr() as *mut c_void),
                &mut size,
                std::ptr::null_mut(),
            )
            .is_ok();
            let text = &text[..if told { size as usize / 2 } else { 0 }];
            let keep = keep(&String::from_utf16_lossy(text));
            let (mut out, mut part, mut n) = (Vec::new(), vec![0u8; 64 * 1024], 0u32);
            loop {
                WinHttpReadData(r.0, part.as_mut_ptr() as *mut c_void, part.len() as u32, &mut n)
                    .map_err(|_| Failure::Away)?;
                if n == 0 {
                    return Ok(Got { bytes: out, keep });
                }
                out.extend_from_slice(&part[..n as usize]);
                if out.len() > LARGEST {
                    return Err(Failure::None);
                }
            }
        }
    }
}
