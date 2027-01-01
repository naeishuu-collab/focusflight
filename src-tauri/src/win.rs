//! Small Windows helpers: the focus clock, suspend notice, toast identity.

use std::ffi::c_void;
use std::sync::OnceLock;

use windows::Win32::Foundation::{COLORREF, ERROR_SUCCESS, HANDLE, HWND};
use windows::Win32::Graphics::Dwm::{DWMWA_CAPTION_COLOR, DwmSetWindowAttribute};
use windows::Win32::System::Power::{
    DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, PowerRegisterSuspendResumeNotification,
};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};
use windows::Win32::System::WindowsProgramming::{QueryInterruptTime, QueryUnbiasedInterruptTime};
use windows::Win32::UI::WindowsAndMessaging::{DEVICE_NOTIFY_CALLBACK, PBT_APMSUSPEND};
use windows::core::{HSTRING, PCWSTR};

/// Milliseconds awake since boot. Monotonic, blind to sleep and clock changes.
pub fn awake_ms() -> u64 {
    let mut t = 0u64;
    unsafe {
        let _ = QueryUnbiasedInterruptTime(&mut t);
    }
    t / 10_000
}

/// Milliseconds spent asleep since boot. Growth means the PC slept.
pub fn slept_ms() -> u64 {
    let t = unsafe { QueryInterruptTime() };
    (t / 10_000).saturating_sub(awake_ms())
}

static ON_SUSPEND: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

unsafe extern "system" fn power(_: *const c_void, kind: u32, _: *const c_void) -> u32 {
    if kind == PBT_APMSUSPEND
        && let Some(f) = ON_SUSPEND.get()
    {
        f();
    }
    0
}

/// Calls `f` just before the PC sleeps, for the life of the process.
pub fn on_suspend(f: impl Fn() + Send + Sync + 'static) {
    if ON_SUSPEND.set(Box::new(f)).is_err() {
        return;
    }
    // Leaked on purpose: Windows keeps the pointer until the process ends.
    let params = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
        Callback: Some(power),
        Context: std::ptr::null_mut(),
    }));
    let mut handle = std::ptr::null_mut();
    unsafe {
        let _ = PowerRegisterSuspendResumeNotification(
            DEVICE_NOTIFY_CALLBACK,
            HANDLE(params as *mut _ as *mut c_void),
            &mut handle,
        );
    }
}

/// Without an installer nobody registers our toast identity, so do it here.
/// Per user, no elevation.
pub fn register_toasts(id: &str, icon: &str) {
    let key = HSTRING::from(format!("Software\\Classes\\AppUserModelId\\{id}"));
    for (name, value) in [("DisplayName", "FocusFlight"), ("IconUri", icon)] {
        let data = HSTRING::from(value);
        let bytes = (data.len() + 1) * 2;
        let done = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                &key,
                &HSTRING::from(name),
                REG_SZ.0,
                Some(PCWSTR(data.as_ptr()).0 as *const c_void),
                bytes as u32,
            )
        };
        if done != ERROR_SUCCESS {
            eprintln!("toast identity not registered: {done:?}");
        }
    }
}

/// Paints the title bar in the page colour so the two read as one surface.
pub fn caption_color(hwnd: HWND, rgb: u32) {
    let bgr = COLORREF((rgb & 0xff) << 16 | (rgb & 0xff00) | rgb >> 16);
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR,
            &bgr as *const _ as *const c_void,
            size_of::<COLORREF>() as u32,
        );
    }
}
