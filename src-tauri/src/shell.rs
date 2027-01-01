//! Window, mini timer and tray. Closing the window mid-flight destroys the
//! web view, so in the background only Rust is left running.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    ICoreWebView2_19,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SetWindowPos,
};
#[cfg(windows)]
use windows::core::Interface;

use crate::engine::{App, say, status_line, step};
use crate::session::Pause;
#[cfg(windows)]
use crate::win;

const TRAY: &str = "tray";
const MIN: LogicalSize<f64> = LogicalSize::new(960.0, 640.0);
const MINI: LogicalSize<f64> = LogicalSize::new(312.0, 96.0);

/// Tauri's own defaults, then switches that cut WebView2's background traffic.
/// Its browser process still opens one connection; see docs/verification.md.
const QUIET: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --disable-background-networking --disable-component-update --disable-domain-reliability \
    --disable-sync --no-pings";

/// Where the window was before it became the mini timer.
type Bounds = (PhysicalPosition<i32>, PhysicalSize<u32>, bool);
static FULL: Mutex<Option<Bounds>> = Mutex::new(None);
static QUITTING: AtomicBool = AtomicBool::new(false);

fn theme(name: &str) -> Option<Theme> {
    match name {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

/// For tests: a window out of sight that never takes the focus from whoever is using the computer.
fn offscreen() -> bool {
    std::env::var_os("FOCUSFLIGHT_OFFSCREEN").is_some()
}

/// Keeps the whole window clear of the taskbar on a small screen.
fn fit(w: &WebviewWindow) {
    let (Ok(Some(m)), Ok(outer), Ok(inner)) = (w.current_monitor(), w.outer_size(), w.inner_size()) else {
        return;
    };
    let area = m.work_area();
    let (wide, high) = (
        outer.width.min(area.size.width),
        outer.height.min(area.size.height),
    );
    if (wide, high) != (outer.width, outer.height) {
        let _ = w.set_size(PhysicalSize::new(
            wide - (outer.width - inner.width),
            high - (outer.height - inner.height),
        ));
    }
    let _ = w.set_position(PhysicalPosition::new(
        area.position.x + (area.size.width - wide) as i32 / 2,
        area.position.y + (area.size.height - high) as i32 / 2,
    ));
}

fn build(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let want = theme(&app.state::<App>().settings().theme);
    let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("FocusFlight")
        .inner_size(1240.0, 800.0)
        .min_inner_size(MIN.width, MIN.height)
        .theme(want)
        .additional_browser_args(QUIET);
    // The title bar then shows the window's own colour, which `chrome` sets.
    #[cfg(target_os = "macos")]
    let w = w.title_bar_style(tauri::TitleBarStyle::Transparent);
    if !offscreen() {
        let w = w.center().build()?;
        fit(&w);
        return Ok(w);
    }
    // A place with no screen is ignored while building, and `show` would take the focus,
    // so the window is moved and shown by hand.
    let w = w.visible(false).focused(false).skip_taskbar(true).build()?;
    #[cfg(windows)]
    unsafe {
        let _ = SetWindowPos(
            w.hwnd()?,
            None,
            -9_000,
            0,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
    Ok(w)
}

/// Brings the window forward, or makes one. A WebView2 made inside an event
/// handler blocks the main thread it is waiting for, so it gets its own thread.
pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("main") {
        if offscreen() {
            return Ok(());
        }
        w.unminimize()?;
        w.show()?;
        return w.set_focus();
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Ok(w) = build(&app)
            && !offscreen()
        {
            let _ = w.set_focus();
        }
    });
    Ok(())
}

/// WebView2 keeps drawing in a minimised window unless it is told otherwise. WebKit stops by itself.
#[cfg(windows)]
pub fn rest(window: &tauri::Window) {
    static RESTING: AtomicBool = AtomicBool::new(false);
    let small = window.is_minimized().unwrap_or(false);
    let Some(w) = window.get_webview_window("main") else {
        return;
    };
    if RESTING.swap(small, Ordering::Relaxed) == small {
        return;
    }
    let _ = w.with_webview(move |v| unsafe {
        let level = if small {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        let _ = v.controller().SetIsVisible(!small);
        if let Ok(core) = v
            .controller()
            .CoreWebView2()
            .and_then(|c| c.cast::<ICoreWebView2_19>())
        {
            let _ = core.SetMemoryUsageTargetLevel(level);
        }
    });
}

pub fn closed(app: &AppHandle) {
    app.state::<App>().sound(crate::audio::Msg::Gate(0.0));
    *FULL.lock().unwrap() = None;
}

/// Whether to live on in the tray now that no window is left.
pub fn stay(app: &AppHandle) -> bool {
    !QUITTING.load(Ordering::Relaxed) && app.state::<App>().engine.lock().unwrap().session.is_some()
}

pub fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::Relaxed);
    app.exit(0);
}

pub fn chrome(app: &AppHandle, name: &str, rgb: u32) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("main") {
        w.set_theme(theme(name))?;
        #[cfg(windows)]
        win::caption_color(windows::Win32::Foundation::HWND(w.hwnd()?.0), rgb);
        #[cfg(target_os = "macos")]
        w.set_background_color(Some(tauri::window::Color(
            (rgb >> 16) as u8,
            (rgb >> 8) as u8,
            rgb as u8,
            255,
        )))?;
    }
    Ok(())
}

pub fn set_mini(app: &AppHandle, on: bool) -> tauri::Result<()> {
    let Some(w) = app.get_webview_window("main") else {
        return Ok(());
    };
    w.unminimize()?;
    take_mini();
    let mut full = FULL.lock().unwrap();
    if on && full.is_none() {
        let maximized = w.is_maximized()?;
        if maximized {
            w.unmaximize()?;
        }
        *full = Some((w.outer_position()?, w.inner_size()?, maximized));
        w.set_min_size(None::<LogicalSize<f64>>)?;
        w.set_decorations(false)?;
        w.set_resizable(false)?;
        w.set_always_on_top(true)?;
        w.set_size(MINI)?;
        if let Some(m) = w.current_monitor()? {
            let (area, scale) = (m.work_area(), m.scale_factor());
            let edge = (20.0 * scale) as i32;
            w.set_position(PhysicalPosition::new(
                area.position.x + area.size.width as i32 - (MINI.width * scale) as i32 - edge,
                area.position.y + area.size.height as i32 - (MINI.height * scale) as i32 - edge,
            ))?;
        }
    } else if !on && let Some((at, size, maximized)) = full.take() {
        w.set_always_on_top(false)?;
        w.set_decorations(true)?;
        w.set_resizable(true)?;
        w.set_size(size)?;
        w.set_position(at)?;
        w.set_min_size(Some(MIN))?;
        if maximized {
            w.maximize()?;
        }
        w.set_focus()?;
    }
    Ok(())
}

fn menu(app: &AppHandle, lang: &str, running: Option<bool>) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, key: &str, on: bool| MenuItem::with_id(app, id, say(lang, key), on, None::<&str>);
    let toggle = if running == Some(false) { "resume" } else { "pause" };
    Menu::with_items(
        app,
        &[
            &item("open", "open", true)?,
            &item("toggle", toggle, running.is_some())?,
            &item("mini", "mini", running.is_some())?,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", "quit", true)?,
        ],
    )
}

/// Queued, never waited for: the caller holds the engine lock, and the main
/// thread may be waiting for that same lock.
pub fn refresh_tray(app: &AppHandle, lang: &str, running: Option<bool>) {
    let (handle, lang) = (app.clone(), lang.to_string());
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = handle.tray_by_id(TRAY) {
            let _ = menu(&handle, &lang, running).and_then(|m| tray.set_menu(Some(m)));
        }
    });
}

pub fn tray(app: &AppHandle) -> tauri::Result<()> {
    let lang = app.state::<App>().settings().lang;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .menu(&menu(app, &lang, None)?)
        .show_menu_on_left_click(false)
        .tooltip("FocusFlight")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                let _ = open(app);
            }
            "toggle" => {
                let _ = step(app, |e, now| {
                    e.with(|s| {
                        if s.running() {
                            s.pause(now, Pause::User)
                        } else {
                            s.resume(now)
                        }
                    })
                });
            }
            "mini" => {
                // The page may still be loading; it asks for the mode itself.
                WANT_MINI.store(true, Ordering::Relaxed);
                let _ = open(app).and_then(|_| app.emit("mini", ()));
            }
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => {
                let _ = open(tray.app_handle());
            }
            TrayIconEvent::Enter { .. } => {
                let _ = tray.set_tooltip(Some(status_line(tray.app_handle())));
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

static WANT_MINI: AtomicBool = AtomicBool::new(false);

/// True once after the tray asked for the mini timer.
pub fn take_mini() -> bool {
    WANT_MINI.swap(false, Ordering::Relaxed)
}
