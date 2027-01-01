#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod db;
mod engine;
mod geo;
mod guard;
mod rewards;
mod session;
mod settings;
mod shell;
mod win;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WindowEvent, ipc::Response};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;

use db::{Db, Filter, Flight, Member, Stats};
use engine::{App, Snapshot, step};
use session::{Airport, Pause, Plan, Session};
use settings::Settings;

type Res<T> = Result<T, String>;

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Boot {
    settings: Settings,
    home: Airport,
    /// The tray asked for the mini timer while no window was open.
    mini: bool,
    snapshot: Snapshot,
}

#[tauri::command]
fn boot(app: AppHandle, st: State<App>) -> Res<Boot> {
    let settings = st.settings();
    let db = st.db.lock().unwrap();
    let home = db
        .airport(&settings.home)
        .or_else(|_| db.airport("HND"))
        .map_err(text)?;
    drop(db);
    Ok(Boot {
        settings,
        home,
        mini: shell::take_mini(),
        snapshot: step(&app, |_, _| Ok(()))?,
    })
}

#[tauri::command]
fn snapshot(app: AppHandle) -> Res<Snapshot> {
    step(&app, |_, _| Ok(()))
}

// --- Flight ------------------------------------------------------------------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Booking {
    origin: String,
    dest: String,
    focus_min: u32,
    round_min: u32,
    break_min: u32,
    task: String,
    category: String,
    aircraft: String,
}

#[tauri::command]
fn book(app: AppHandle, st: State<App>, booking: Booking) -> Res<Snapshot> {
    let b = booking;
    if b.origin == b.dest || !(1..=720).contains(&b.focus_min) {
        return Err("bad-booking".into());
    }
    let db = st.db.lock().unwrap();
    let origin = db.airport(&b.origin).map_err(text)?;
    let dest = db.airport(&b.dest).map_err(text)?;
    let id = db.new_id().map_err(text)?;
    drop(db);
    let dice = u32::from_str_radix(&id[..6], 16).unwrap_or(0);
    let plan = Plan {
        distance_km: geo::distance_km((origin.lat, origin.lon), (dest.lat, dest.lon)),
        origin,
        dest,
        focus_ms: b.focus_min as u64 * 60_000,
        round_ms: b.round_min.min(720) as u64 * 60_000,
        break_ms: b.break_min.min(120) as u64 * 60_000,
        task: b.task.trim().chars().take(80).collect(),
        category: b.category,
        aircraft: b.aircraft,
    };
    let flight_no = format!("KJ{}", 100 + dice % 900);
    let seat = format!("{}{}", 1 + dice / 900 % 38, if dice & 1 == 0 { 'A' } else { 'K' });
    step(&app, |e, _| {
        if e.session.is_some() {
            return Err("already-flying".into());
        }
        e.arrival = None;
        e.released = false;
        e.session = Some(Session::new(id, flight_no, seat, plan));
        Ok(())
    })
}

#[tauri::command]
fn depart(app: AppHandle) -> Res<Snapshot> {
    step(&app, |e, now| e.with(|s| s.depart(now, db::wall())))
}

#[tauri::command]
fn pause(app: AppHandle) -> Res<Snapshot> {
    step(&app, |e, now| e.with(|s| s.pause(now, Pause::User)))
}

#[tauri::command]
fn resume(app: AppHandle) -> Res<Snapshot> {
    step(&app, |e, now| e.with(|s| s.resume(now)))
}

#[tauri::command]
fn end_flight(app: AppHandle) -> Res<Snapshot> {
    step(&app, |e, now| e.with(|s| s.cancel(now)))
}

/// Closes the arrival screen.
#[tauri::command]
fn dismiss(app: AppHandle) -> Res<Snapshot> {
    step(&app, |e, _| {
        e.arrival = None;
        Ok(())
    })
}

/// Emergency release: protection stays off until this flight ends.
#[tauri::command]
fn release(app: AppHandle) -> Res<Snapshot> {
    step(&app, |e, _| {
        e.released = true;
        Ok(())
    })
}

// --- Airports and records --------------------------------------------------------

#[tauri::command(async)]
fn search_airports(st: State<App>, text: String) -> Res<Vec<Airport>> {
    st.db.lock().unwrap().search_airports(&text).map_err(self::text)
}

#[tauri::command(async)]
fn destinations(st: State<App>, origin: String, minutes: u32) -> Res<Vec<Airport>> {
    let db = st.db.lock().unwrap();
    let from = db.airport(&origin).map_err(text)?;
    db.destinations(&from, minutes).map_err(text)
}

/// (kilometres, typical block time in minutes)
#[tauri::command]
fn route(origin: (f64, f64), dest: (f64, f64)) -> (f64, u32) {
    let km = geo::distance_km(origin, dest);
    (km, geo::block_minutes(km))
}

#[tauri::command(async)]
fn flights(st: State<App>, filter: Filter) -> Res<Vec<Flight>> {
    st.db.lock().unwrap().flights(&filter).map_err(text)
}

#[tauri::command(async)]
fn recent_tasks(st: State<App>) -> Res<Vec<String>> {
    st.db.lock().unwrap().recent_tasks().map_err(text)
}

#[tauri::command(async)]
fn stats(st: State<App>, range: String) -> Res<Stats> {
    st.db.lock().unwrap().stats(&range).map_err(text)
}

#[tauri::command(async)]
fn member(st: State<App>) -> Res<Member> {
    st.db.lock().unwrap().member().map_err(text)
}

// --- Settings and data -------------------------------------------------------------

#[tauri::command]
fn save_settings(app: AppHandle, st: State<App>, settings: Settings) -> Res<Settings> {
    let new = settings.clean();
    let old = st.settings();
    if new.autostart != old.autostart {
        let auto = app.autolaunch();
        if new.autostart {
            auto.enable()
        } else {
            auto.disable()
        }
        .map_err(text)?;
    }
    st.db.lock().unwrap().save_settings(&new).map_err(text)?;
    st.replace_settings(new.clone());
    step(&app, |_, _| Ok(()))?;
    Ok(new)
}

#[tauri::command(async)]
fn running_apps() -> Vec<String> {
    guard::running()
}

/// Returns the saved path, or nothing when the dialog was cancelled.
#[tauri::command(async)]
fn backup(app: AppHandle, st: State<App>) -> Res<Option<String>> {
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name("FocusFlight-backup.db")
        .add_filter("FocusFlight", &["db"])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = path.into_path().map_err(text)?;
    st.db.lock().unwrap().backup_to(&path)?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command(async)]
fn restore(app: AppHandle, st: State<App>) -> Res<Option<Settings>> {
    if st.engine.lock().unwrap().session.is_some() {
        return Err("in-flight".into());
    }
    let picked = app
        .dialog()
        .file()
        .add_filter("FocusFlight", &["db"])
        .blocking_pick_file();
    let Some(path) = picked else { return Ok(None) };
    let path = path.into_path().map_err(text)?;
    let mut db = st.db.lock().unwrap();
    db.restore_from(&path)?;
    let settings = db.settings();
    drop(db);
    st.replace_settings(settings.clone());
    step(&app, |_, _| Ok(()))?;
    Ok(Some(settings))
}

/// BC1 texture: width, height, then mips. `skip` drops the largest levels.
#[tauri::command(async)]
fn texture(name: String, skip: u32) -> Res<Response> {
    let all: &[u8] = match name.as_str() {
        "day" => include_bytes!("../assets/earth-day.bc1"),
        "night" => include_bytes!("../assets/earth-night.bc1"),
        "clouds" => include_bytes!("../assets/earth-clouds.bc1"),
        _ => return Err("no such texture".into()),
    };
    let size = |at: usize| u32::from_le_bytes(all[at..at + 4].try_into().unwrap());
    let (mut w, mut h, mut from) = (size(0), size(4), 8usize);
    for _ in 0..skip.min(4) {
        from += (w * h / 2) as usize;
        (w, h) = (w / 2, h / 2);
    }
    let mut out = Vec::with_capacity(8 + all.len() - from);
    out.extend(w.to_le_bytes());
    out.extend(h.to_le_bytes());
    out.extend(&all[from..]);
    Ok(Response::new(out))
}

#[tauri::command]
fn set_mini(app: AppHandle, on: bool) -> Res<()> {
    shell::set_mini(&app, on).map_err(text)
}

/// Matches the title bar to the page. The page passes the theme, because its
/// setting may not be saved yet and a flight is always dark.
#[tauri::command]
fn chrome(app: AppHandle, rgb: u32, theme: String) -> Res<()> {
    shell::chrome(&app, &theme, rgb).map_err(text)
}

fn main() {
    let app = tauri::Builder::default()
        // First, so a second launch only brings this one forward.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // The update and uninstall scripts use --quit. The flight is saved.
            if args.iter().any(|a| a == "--quit") {
                shell::quit(app);
            } else if !args.iter().any(|a| a == "--background") {
                let _ = shell::open(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--background"]),
        ))
        .invoke_handler(tauri::generate_handler![
            boot,
            snapshot,
            book,
            depart,
            pause,
            resume,
            end_flight,
            dismiss,
            release,
            search_airports,
            destinations,
            route,
            flights,
            recent_tasks,
            stats,
            member,
            save_settings,
            running_apps,
            backup,
            restore,
            texture,
            set_mini,
            chrome
        ])
        .setup(|app| {
            if std::env::args().any(|a| a == "--quit") {
                std::process::exit(0); // nothing was running
            }
            // The override keeps test runs away from real data.
            let dir = match std::env::var_os("FOCUSFLIGHT_DATA_DIR") {
                Some(d) => d.into(),
                None => app.path().app_local_data_dir()?,
            };
            std::fs::create_dir_all(&dir)?;
            let icon = dir.join("icon.png");
            if !icon.exists() {
                let _ = std::fs::write(&icon, include_bytes!("../icons/128x128.png"));
            }
            win::register_toasts(&app.config().identifier, &icon.display().to_string());

            app.manage(App::new(Db::open(&dir.join("focusflight.db"))?));
            engine::spawn(app.handle().clone());
            let handle = app.handle().clone();
            win::on_suspend(move || {
                let _ = step(&handle, |e, now| e.with(|s| s.pause(now, Pause::Sleep)));
            });
            shell::tray(app.handle())?;
            if !std::env::args().any(|a| a == "--background") {
                shell::open(app.handle())?;
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Destroyed => shell::closed(window.app_handle()),
            WindowEvent::Resized(_) => shell::rest(window),
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to start FocusFlight");

    app.run(|app, event| {
        if let tauri::RunEvent::ExitRequested { api, code: None, .. } = event {
            // The last window closed. Keep flying from the tray, or leave.
            if shell::stay(app) {
                api.prevent_exit();
            }
        } else if let tauri::RunEvent::Exit = event {
            engine::save_now(app);
        }
    });
}
