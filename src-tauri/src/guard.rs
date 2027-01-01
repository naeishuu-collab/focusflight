//! Focus protection. Watches which window comes to the front and minimises the
//! ones the user asked to keep away. Never ends a process, never changes the
//! system.

use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc::channel;
use std::thread::JoinHandle;

use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::Threading::{
    GetCurrentThreadId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, HWINEVENTHOOK, IUIAutomation, IUIAutomationValuePattern, SetWinEventHook,
    TreeScope_Descendants, UIA_ControlTypePropertyId, UIA_EditControlTypeId, UIA_ValuePatternId,
    UnhookWinEvent,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, EVENT_OBJECT_NAMECHANGE, EVENT_SYSTEM_FOREGROUND, EnumChildWindows, EnumWindows,
    GWL_EXSTYLE, GetForegroundWindow, GetMessageW, GetWindowLongW, GetWindowTextLengthW,
    GetWindowThreadProcessId, IsWindowVisible, MSG, OBJID_WINDOW, PostThreadMessageW, SW_MINIMIZE,
    ShowWindowAsync, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WM_QUIT, WS_EX_TOOLWINDOW,
};
use windows::core::{BOOL, PWSTR};

use crate::settings::Block;

const BROWSERS: [&str; 7] = [
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "brave.exe",
    "vivaldi.exe",
    "opera.exe",
    "arc.exe",
];

/// Parts of Windows that must stay usable in allow-only mode.
const SHELL: [&str; 11] = [
    "explorer.exe",
    "focusflight.exe",
    "searchhost.exe",
    "startmenuexperiencehost.exe",
    "shellexperiencehost.exe",
    "shellhost.exe",
    "lockapp.exe",
    "logonui.exe",
    "consent.exe",
    "textinputhost.exe",
    "taskmgr.exe",
];

pub fn app_blocked(rules: &Block, exe: &str) -> bool {
    let listed = rules.apps.iter().any(|a| a == exe);
    if SHELL.contains(&exe) {
        false
    } else if rules.allow_only {
        !listed
    } else {
        listed
    }
}

/// The rule that matches an address-bar text, if any.
pub fn site_blocked<'a>(rules: &'a Block, address: &str) -> Option<&'a str> {
    let rest = address.trim();
    let rest = rest.split_once("://").map_or(rest, |p| p.1);
    let host = rest.split(['/', '?', '#', ':']).next()?.to_lowercase();
    rules
        .sites
        .iter()
        .find(|s| host == **s || host.strip_suffix(s.as_str()).is_some_and(|h| h.ends_with('.')))
        .map(String::as_str)
}

fn exe_of_pid(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let got = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        got.ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        Some(Path::new(&path).file_name()?.to_string_lossy().to_lowercase())
    }
}

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

/// Store apps draw inside a host process; the real one owns a child window.
fn exe_of(hwnd: HWND) -> Option<String> {
    let host = pid_of(hwnd);
    let exe = exe_of_pid(host)?;
    if exe != "applicationframehost.exe" {
        return Some(exe);
    }
    unsafe extern "system" fn child(hwnd: HWND, found: LPARAM) -> BOOL {
        let slot = unsafe { &mut *(found.0 as *mut (u32, u32)) };
        let pid = pid_of(hwnd);
        if pid != slot.0 {
            slot.1 = pid;
            return false.into();
        }
        true.into()
    }
    let mut slot = (host, 0u32);
    unsafe {
        let _ = EnumChildWindows(Some(hwnd), Some(child), LPARAM(&mut slot as *mut _ as isize));
    }
    // A frame with no app in it yet is the host itself: leave it alone.
    if slot.1 == 0 { None } else { exe_of_pid(slot.1) }
}

fn address_bar(ui: &IUIAutomation, hwnd: HWND) -> Option<String> {
    unsafe {
        let root = ui.ElementFromHandle(hwnd).ok()?;
        let edit = ui
            .CreatePropertyCondition(UIA_ControlTypePropertyId, &UIA_EditControlTypeId.0.into())
            .ok()?;
        let bar = root.FindFirst(TreeScope_Descendants, &edit).ok()?;
        let value: IUIAutomationValuePattern = bar.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
        Some(value.CurrentValue().ok()?.to_string())
    }
}

struct Watch {
    rules: Block,
    ui: Option<IUIAutomation>,
    hit: Box<dyn Fn(&str)>,
}

impl Watch {
    fn check(&self, hwnd: HWND) {
        if hwnd.is_invalid() {
            return;
        }
        let Some(exe) = exe_of(hwnd) else { return };
        let what = if app_blocked(&self.rules, &exe) {
            Some(exe.trim_end_matches(".exe").to_string())
        } else if !self.rules.sites.is_empty() && BROWSERS.contains(&exe.as_str()) {
            self.ui
                .as_ref()
                .and_then(|ui| address_bar(ui, hwnd))
                .and_then(|a| site_blocked(&self.rules, &a).map(str::to_string))
        } else {
            None
        };
        if let Some(what) = what {
            unsafe {
                let _ = ShowWindowAsync(hwnd, SW_MINIMIZE);
            }
            (self.hit)(&what);
        }
    }
}

thread_local! {
    static WATCH: std::cell::RefCell<Option<Watch>> = const { std::cell::RefCell::new(None) };
}

unsafe extern "system" fn on_event(
    _: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    _: i32,
    _: u32,
    _: u32,
) {
    if object != OBJID_WINDOW.0 {
        return;
    }
    // A new title in the front window means a new page or tab.
    if event == EVENT_OBJECT_NAMECHANGE && hwnd != unsafe { GetForegroundWindow() } {
        return;
    }
    // UI Automation can pump messages and re-enter; skip the nested event.
    WATCH.with(|w| {
        if let Ok(w) = w.try_borrow_mut()
            && let Some(w) = w.as_ref()
        {
            w.check(hwnd)
        }
    });
}

/// Holds the watcher thread while protection is on.
#[derive(Default)]
pub struct Guard(Mutex<Option<(Block, u32, JoinHandle<()>)>>);

impl Guard {
    /// Starts, restarts or stops the watcher so that it matches `rules`.
    pub fn set(&self, rules: Option<Block>, hit: impl Fn(&str) + Send + 'static) {
        let mut slot = self.0.lock().unwrap();
        if slot.as_ref().map(|s| &s.0) == rules.as_ref() {
            return;
        }
        if let Some((_, thread, handle)) = slot.take() {
            unsafe {
                let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            // Detached: joining could wait on the engine lock held by our caller.
            drop(handle);
        }
        let Some(rules) = rules else { return };
        let (tx, rx) = channel();
        let copy = rules.clone();
        let handle = std::thread::spawn(move || unsafe {
            let com = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            let ui = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
            let watch = Watch {
                rules: copy,
                ui,
                hit: Box::new(hit),
            };
            WATCH.with(|w| *w.borrow_mut() = Some(watch));
            let flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
            let hooks = [EVENT_SYSTEM_FOREGROUND, EVENT_OBJECT_NAMECHANGE]
                .map(|e| SetWinEventHook(e, e, None, Some(on_event), 0, 0, flags));
            let mut msg = MSG::default();
            // GetMessage creates the queue; only then can `set` post to it.
            let _ = windows::Win32::UI::WindowsAndMessaging::PeekMessageW(
                &mut msg,
                None,
                0,
                0,
                windows::Win32::UI::WindowsAndMessaging::PM_NOREMOVE,
            );
            let _ = tx.send(GetCurrentThreadId());
            WATCH.with(|w| {
                if let Some(w) = w.borrow().as_ref() {
                    w.check(GetForegroundWindow())
                }
            });
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                DispatchMessageW(&msg);
            }
            for h in hooks {
                let _ = UnhookWinEvent(h);
            }
            WATCH.with(|w| w.borrow_mut().take());
            if com {
                CoUninitialize();
            }
        });
        if let Ok(thread) = rx.recv() {
            *slot = Some((rules, thread, handle));
        }
    }
}

/// Apps with a visible window, to pick from in Settings.
pub fn running() -> Vec<String> {
    unsafe extern "system" fn each(hwnd: HWND, list: LPARAM) -> BOOL {
        let list = unsafe { &mut *(list.0 as *mut Vec<String>) };
        let shown = unsafe {
            IsWindowVisible(hwnd).as_bool()
                && GetWindowTextLengthW(hwnd) > 0
                && GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 == 0
        };
        if shown && let Some(exe) = exe_of(hwnd) {
            list.push(exe);
        }
        true.into()
    }
    let mut list: Vec<String> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut list as *mut _ as isize));
    }
    list.retain(|e| !SHELL.contains(&e.as_str()));
    list.sort();
    list.dedup();
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(allow_only: bool) -> Block {
        Block {
            enabled: true,
            allow_only,
            apps: vec!["discord.exe".into()],
            sites: vec!["youtube.com".into(), "x.com".into()],
        }
    }

    #[test]
    fn lists_work_both_ways_and_windows_stays_usable() {
        assert!(app_blocked(&rules(false), "discord.exe"));
        assert!(!app_blocked(&rules(false), "code.exe"));
        assert!(!app_blocked(&rules(true), "discord.exe"));
        assert!(app_blocked(&rules(true), "code.exe"));
        for exe in ["explorer.exe", "focusflight.exe", "taskmgr.exe"] {
            assert!(!app_blocked(&rules(true), exe));
        }
    }

    #[test]
    fn sites_match_the_domain_and_not_lookalikes() {
        let r = rules(false);
        for hit in [
            "youtube.com",
            "https://www.youtube.com/watch?v=1",
            "m.youtube.com/a",
            "HTTPS://X.COM:443/home",
        ] {
            assert!(site_blocked(&r, hit).is_some(), "{hit}");
        }
        for miss in [
            "netflix.com",
            "notyoutube.com",
            "youtube.com.example.org",
            "https://a.org/?u=youtube.com",
            "how to use x.com",
            "",
        ] {
            assert!(site_blocked(&r, miss).is_none(), "{miss}");
        }
    }
}
