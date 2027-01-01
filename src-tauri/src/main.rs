#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod db;
mod engine;
mod geo;
mod guard;
mod legs;
mod net;
mod rewards;
mod session;
mod settings;
mod shell;
mod tiles;
#[cfg_attr(target_os = "macos", path = "mac.rs")]
mod win;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WindowEvent, ipc::Response};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;

use audio::Msg;
use db::{Db, Filter, Flight, Member, Stats};
use engine::{App, Snapshot, step};
use session::{Airport, Pause, Plan, Session};
use settings::Settings;
use tiles::{Tile, Tiles};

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
    /// `left` or `right`: the window the traveller wants. Anything else leaves it to chance.
    #[serde(default)]
    side: String,
    #[serde(default)]
    passenger: String,
}

/// The shortest focus that can be booked. Tests with their own data may go lower, or a whole flight takes too long to check.
fn least() -> u32 {
    if std::env::var_os("FOCUSFLIGHT_DATA_DIR").is_some() {
        1
    } else {
        settings::FOCUS_MIN
    }
}

#[tauri::command]
fn book(app: AppHandle, st: State<App>, booking: Booking) -> Res<Snapshot> {
    let b = booking;
    if b.origin == b.dest || !(least()..=settings::FOCUS_MAX).contains(&b.focus_min) {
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
    let letter = match b.side.as_str() {
        "left" => 'A',
        "right" => 'K',
        _ if dice & 1 == 0 => 'A',
        _ => 'K',
    };
    let seat = format!("{}{}", 1 + dice / 900 % 38, letter);
    let passenger = b.passenger.trim().chars().take(30).collect();
    step(&app, |e, _| {
        if e.session.is_some() {
            return Err("already-flying".into());
        }
        e.arrival = None;
        e.released = false;
        e.skip = [false; 2];
        e.session = Some(Session::new(id, flight_no, seat, plan).issue(passenger, db::wall()));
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

/// Shows the cruise instead of the departure or arrival under way. The clock is not touched.
#[tauri::command]
fn skip(app: AppHandle) -> Res<Snapshot> {
    step(&app, |e, now| {
        e.skip(now);
        Ok(())
    })
}

// --- Sounds the page causes ------------------------------------------------------

#[tauri::command]
fn rip(st: State<App>, teeth: u32, off: bool) {
    let s = st.settings();
    if s.paper && !s.muted {
        st.sound(Msg::Rip(teeth, off, s.volume));
    }
}

/// The printer at the desk, in step with the paper in Pass.tsx.
#[tauri::command]
fn issue(st: State<App>) {
    let s = st.settings();
    if s.paper && !s.muted {
        st.sound(Msg::Print(s.volume));
    }
}

/// Saves a picture of a pass where the user says. The name is only a suggestion to the dialog.
#[tauri::command(async)]
fn save_picture(app: AppHandle, request: tauri::ipc::Request<'_>) -> Res<bool> {
    let tauri::ipc::InvokeBody::Raw(png) = request.body() else {
        return Err("bad-picture".into());
    };
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") || png.len() > 32 << 20 {
        return Err("bad-picture".into());
    }
    let name = request
        .headers()
        .get("name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(60)
        .collect();
    let picked = app
        .dialog()
        .file()
        .set_file_name(format!("{name}.png"))
        .add_filter("PNG", &["png"])
        .blocking_save_file();
    let Some(path) = picked else { return Ok(false) };
    std::fs::write(path.into_path().map_err(text)?, png).map_err(text)?;
    Ok(true)
}

/// The terminal is heard while the boarding pass is on screen.
#[tauri::command]
fn gate(st: State<App>, on: bool) {
    let s = st.settings();
    let gain = if on && s.flight_sounds && !s.muted {
        s.volume * s.volume
    } else {
        0.0
    };
    st.sound(Msg::Gate(gain));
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

/// The airport's longest runway: both names, true heading of the first, metres.
#[derive(Serialize, Debug, PartialEq)]
struct Runway {
    ends: [&'static str; 2],
    heading: f64,
    length: f64,
    width: f64,
    elevation: f64,
    /// The middle of the runway.
    lat: f64,
    lon: f64,
}

#[tauri::command]
fn runway(iata: String) -> Option<Runway> {
    let line = include_str!("../assets/runways.tsv")
        .lines()
        .find(|l| l.split('\t').next() == Some(&iata))?;
    let f: Vec<&'static str> = line.split('\t').collect();
    let n = |i: usize| f.get(i)?.trim().parse().ok();
    Some(Runway {
        ends: [f.get(1)?, f.get(2)?],
        heading: n(3)?,
        length: n(4)?,
        width: n(5)?,
        elevation: n(6)?,
        lat: n(7)?,
        lon: n(8)?,
    })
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
    app.state::<Tiles>().settings(new.earth == "online", new.cache_mb);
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
    // The dialog may have stood open for long. Nothing can be booked while the records are replaced.
    let eng = st.engine.lock().unwrap();
    if eng.session.is_some() {
        return Err("in-flight".into());
    }
    let mut db = st.db.lock().unwrap();
    db.restore_from(&path)?;
    let settings = db.settings();
    drop(db);
    st.replace_settings(settings.clone());
    drop(eng);
    app.state::<Tiles>()
        .settings(settings.earth == "online", settings.cache_mb);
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
        "height" => include_bytes!("../assets/earth-height.bc1"),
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

/// Models and plates made in Blender, sent as bytes so the page needs no network.
#[tauri::command(async)]
fn asset(name: String) -> Res<Response> {
    let all: &[u8] = match name.as_str() {
        "kamome.glb" => include_bytes!("../assets/kamome.glb"),
        "tsubame.glb" => include_bytes!("../assets/tsubame.glb"),
        "ahodori.glb" => include_bytes!("../assets/ahodori.glb"),
        "parked.glb" => include_bytes!("../assets/parked.glb"),
        "airport.glb" => include_bytes!("../assets/airport.glb"),
        "cabin.webp" => include_bytes!("../assets/cabin.webp"),
        "cabin-mask.webp" => include_bytes!("../assets/cabin-mask.webp"),
        "cabin-depth.bin" => include_bytes!("../assets/cabin-depth.bin"),
        "cloud-noise.bin" => include_bytes!("../assets/cloud-noise.bin"),
        _ => return Err("no such asset".into()),
    };
    Ok(Response::new(all.to_vec()))
}

// --- The real Earth ----------------------------------------------------------------

/// Fetching blocks, so it runs on threads meant for that.
#[tauri::command]
async fn tile(app: AppHandle, tile: Tile) -> Res<Response> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Tiles>().tile(tile))
        .await
        .map_err(text)?
        .map(Response::new)
        .map_err(text)
}

#[tauri::command(async)]
fn tiles_info(t: State<Tiles>) -> tiles::Info {
    t.info()
}

#[tauri::command(async)]
fn tiles_clear(t: State<Tiles>) -> Res<tiles::Info> {
    t.clear()?;
    Ok(t.info())
}

#[tauri::command(async)]
fn tiles_estimate(t: State<Tiles>, tiles: Vec<Tile>) -> tiles::Estimate {
    t.estimate(tiles)
}

/// Opens the page of a data provider in the browser, only ever one of these.
#[tauri::command]
fn credit(name: String) -> Res<()> {
    let url = match name.as_str() {
        "gsi" => "https://maps.gsi.go.jp/development/ichiran.html",
        "eox" => "https://cloudless.eox.at",
        "nasa" => "https://www.earthdata.nasa.gov/data/tools/gibs",
        "terrain" => "https://github.com/tilezen/joerd/blob/master/docs/attribution.md",
        "map" => "https://openfreemap.org",
        "omt" => "https://openmaptiles.org",
        "osm" => "https://www.openstreetmap.org/copyright",
        "ccby" => "https://creativecommons.org/licenses/by/4.0/",
        _ => return Err("no such page".into()),
    };
    std::process::Command::new(if cfg!(windows) { "explorer" } else { "open" })
        .arg(url)
        .spawn()
        .map(drop)
        .map_err(text)
}

/// Starts fetching a route ahead of the flight. An empty list stops it.
#[tauri::command(async)]
fn tiles_preload(app: AppHandle, tiles: Vec<Tile>) {
    tiles::preload(&app, tiles);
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
            skip,
            credit,
            rip,
            issue,
            save_picture,
            gate,
            runway,
            asset,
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
            tile,
            tiles_info,
            tiles_clear,
            tiles_estimate,
            tiles_preload,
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
            #[cfg(windows)]
            {
                let icon = dir.join("icon.png");
                if !icon.exists() {
                    let _ = std::fs::write(&icon, include_bytes!("../icons/128x128.png"));
                }
                win::register_toasts(&app.config().identifier, &icon.display().to_string());
            }

            let st = App::new(Db::open(&dir.join("focusflight.db"))?);
            let (tiles, s) = (Tiles::new(&dir.join("tiles.db")), st.settings());
            tiles.settings(s.earth == "online", s.cache_mb);
            app.manage(tiles);
            app.manage(st);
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
            #[cfg(windows)]
            WindowEvent::Resized(_) => shell::rest(window),
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to start FocusFlight");

    app.run(|app, event| {
        if let tauri::RunEvent::ExitRequested {
            ref api, code: None, ..
        } = event
        {
            // The last window closed. Keep flying from the tray, or leave.
            if shell::stay(app) {
                api.prevent_exit();
            }
        } else if let tauri::RunEvent::Exit = event {
            engine::save_now(app);
        }
        // A click on the Dock icon.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            let _ = shell::open(app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runways_are_found_and_every_line_is_whole() {
        let r = runway("HND".into()).unwrap();
        assert_eq!(r.ends, ["16L", "34R"]);
        assert!((r.heading - 150.0).abs() < 2.0 && r.length > 3_000.0);
        assert!(geo::distance_km((r.lat, r.lon), (35.5497, 139.787)) < 2.0);
        assert_eq!(runway("???".into()), None);
        for l in include_str!("../assets/runways.tsv").lines() {
            let r = runway(l[..3].into()).unwrap();
            assert!((0.0..360.0).contains(&r.heading) && r.length > 300.0, "{l}");
        }
    }
}
