//! Small macOS helpers with the same names as `win.rs`: the focus clock and the suspend notice.

use std::ptr::NonNull;

use block2::RcBlock;
use objc2_app_kit::{NSWorkspace, NSWorkspaceWillSleepNotification};
use objc2_foundation::NSNotification;

unsafe extern "C" {
    fn clock_gettime_nsec_np(clock: u32) -> u64;
}
const CLOCK_MONOTONIC_RAW: u32 = 4; // goes on during sleep
const CLOCK_UPTIME_RAW: u32 = 8; // stops during sleep

/// Milliseconds awake since boot. Monotonic, blind to sleep and clock changes.
pub fn awake_ms() -> u64 {
    unsafe { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1_000_000 }
}

/// Milliseconds spent asleep since boot. Growth means the Mac slept.
pub fn slept_ms() -> u64 {
    let all = unsafe { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) } / 1_000_000;
    all.saturating_sub(awake_ms())
}

/// Calls `f` just before the Mac sleeps, for the life of the process.
pub fn on_suspend(f: impl Fn() + Send + Sync + 'static) {
    let block = RcBlock::new(move |_: NonNull<NSNotification>| f());
    let centre = NSWorkspace::sharedWorkspace().notificationCenter();
    unsafe {
        // The centre keeps the observer until the process ends.
        centre.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceWillSleepNotification),
            None,
            None,
            &block,
        );
    }
}
