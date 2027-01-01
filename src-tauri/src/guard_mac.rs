//! Focus protection on a Mac: hides the app that came to the front, as ⌘H does.
//! Needs no permission. Sites are not watched: reading another app's address bar would
//! need the Accessibility permission, which covers far more than that.

use std::ptr::NonNull;
use std::sync::{Mutex, Once};

use block2::RcBlock;
use objc2_app_kit::{
    NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace, NSWorkspaceApplicationKey,
    NSWorkspaceDidActivateApplicationNotification,
};
use objc2_foundation::NSNotification;

use super::app_blocked;
use crate::settings::Block;

/// Parts of macOS that must stay usable in allow-only mode.
pub const SHELL: [&str; 11] = [
    "finder",
    "focusflight",
    "dock",
    "loginwindow",
    "spotlight",
    "controlcenter",
    "notificationcenter",
    "usernotificationcenter",
    "securityagent",
    "system settings",
    "activity monitor",
];

type Hit = Box<dyn Fn(&str) + Send>;
static WATCH: Mutex<Option<(Block, Hit)>> = Mutex::new(None);

/// The name of the program file, lowercase. It is the same in every language.
fn name(app: &NSRunningApplication) -> Option<String> {
    Some(
        app.executableURL()?
            .lastPathComponent()?
            .to_string()
            .to_lowercase(),
    )
}

fn check(app: &NSRunningApplication) {
    let Some(name) = name(app) else { return };
    if let Some((rules, hit)) = WATCH.lock().unwrap().as_ref()
        && app_blocked(rules, &name)
    {
        app.hide();
        hit(&name);
    }
}

#[derive(Default)]
pub struct Guard(());

impl Guard {
    /// Starts, changes or stops the watch so that it matches `rules`.
    pub fn set(&self, rules: Option<Block>, hit: impl Fn(&str) + Send + 'static) {
        {
            let mut watch = WATCH.lock().unwrap();
            if watch.as_ref().map(|w| &w.0) == rules.as_ref() {
                return;
            }
            *watch = rules.map(|r| (r, Box::new(hit) as Hit));
            if watch.is_none() {
                return;
            }
        }
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            let block = RcBlock::new(|n: NonNull<NSNotification>| {
                let app = unsafe { n.as_ref() }
                    .userInfo()
                    .and_then(|i| i.objectForKey(unsafe { NSWorkspaceApplicationKey }))
                    .and_then(|a| a.downcast::<NSRunningApplication>().ok());
                if let Some(app) = app {
                    check(&app);
                }
            });
            let centre = NSWorkspace::sharedWorkspace().notificationCenter();
            unsafe {
                centre.addObserverForName_object_queue_usingBlock(
                    Some(NSWorkspaceDidActivateApplicationNotification),
                    None,
                    None,
                    &block,
                );
            }
        });
        // On its own thread: the caller holds the engine lock.
        std::thread::spawn(|| {
            if let Some(app) = NSWorkspace::sharedWorkspace().frontmostApplication() {
                check(&app);
            }
        });
    }
}

/// Apps with a place in the Dock, to pick from in Settings.
pub fn running() -> Vec<String> {
    let mut list: Vec<String> = NSWorkspace::sharedWorkspace()
        .runningApplications()
        .iter()
        .filter(|a| a.activationPolicy() == NSApplicationActivationPolicy::Regular)
        .filter_map(|a| name(&a))
        .filter(|n| !SHELL.contains(&n.as_str()))
        .collect();
    list.sort();
    list.dedup();
    list
}
