//! HTTPS GET through NSURLSession.

use std::sync::OnceLock;
use std::sync::mpsc::channel;

use block2::RcBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2_foundation::{
    NSData, NSError, NSHTTPURLResponse, NSMutableURLRequest, NSString, NSURL, NSURLRequestCachePolicy,
    NSURLResponse, NSURLSession, NSURLSessionConfiguration,
};

use super::{Failure, Got, LARGEST, keep};

/// One session, so many small tiles share one line. Keeps no cookies and no cache of its own.
#[derive(Default)]
pub struct Net(OnceLock<Retained<NSURLSession>>);

impl Net {
    fn session(&self) -> &NSURLSession {
        self.0.get_or_init(|| {
            let c = NSURLSessionConfiguration::ephemeralSessionConfiguration();
            c.setRequestCachePolicy(NSURLRequestCachePolicy::ReloadIgnoringLocalCacheData);
            c.setTimeoutIntervalForRequest(15.0);
            c.setTimeoutIntervalForResource(40.0);
            NSURLSession::sessionWithConfiguration(&c)
        })
    }

    pub fn fetch(&self, host: &str, path: &str) -> Result<Got, Failure> {
        autoreleasepool(|_| {
            let text = NSString::from_str(&format!("https://{host}/{path}"));
            let url = NSURL::URLWithString(&text).ok_or(Failure::None)?;
            let ask = NSMutableURLRequest::requestWithURL(&url);
            ask.setValue_forHTTPHeaderField(
                Some(&NSString::from_str("tile-client/1.0")),
                &NSString::from_str("User-Agent"),
            );
            let (tx, rx) = channel();
            let done = RcBlock::new(move |data: *mut NSData, r: *mut NSURLResponse, e: *mut NSError| {
                let _ = tx.send(unsafe { read(data, r, e) });
            });
            let task = unsafe { self.session().dataTaskWithRequest_completionHandler(&ask, &done) };
            task.resume();
            rx.recv().unwrap_or(Err(Failure::Away))
        })
    }
}

/// The pointers are the ones the system hands to a completion handler: valid or null.
unsafe fn read(data: *mut NSData, r: *mut NSURLResponse, e: *mut NSError) -> Result<Got, Failure> {
    let (data, r, e) = unsafe { (data.as_ref(), r.as_ref(), e.as_ref()) };
    let r = r
        .filter(|_| e.is_none())
        .and_then(|r| r.downcast_ref::<NSHTTPURLResponse>())
        .ok_or(Failure::Away)?;
    match r.statusCode() {
        200 => {}
        204 | 404 | 410 => return Err(Failure::None),
        _ => return Err(Failure::Away),
    }
    let data = data.ok_or(Failure::Away)?;
    if data.len() > LARGEST {
        return Err(Failure::None);
    }
    let told = r.valueForHTTPHeaderField(&NSString::from_str("Cache-Control"));
    let keep = keep(&told.map(|t| t.to_string()).unwrap_or_default());
    Ok(Got {
        bytes: data.to_vec(),
        keep,
    })
}
