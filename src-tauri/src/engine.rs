//! Owns the live session. One thread sleeps until the next phase boundary;
//! every change, from it or from the UI, goes through `step`.

use std::sync::mpsc::Sender;
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::audio::{self, Msg, Sound};
use crate::db::{Arrival, Db, wall};
use crate::guard::Guard;
use crate::session::{Pause, Phase, Session};
use crate::settings::Settings;
use crate::{legs, shell, win};

const CHECKPOINT_MS: u64 = 60_000;

pub struct App {
    pub db: Mutex<Db>,
    pub engine: Mutex<Engine>,
    settings: Mutex<Settings>,
    wake: Condvar,
    audio: Mutex<Sender<Msg>>,
    guard: Guard,
}

#[derive(Default)]
pub struct Engine {
    pub session: Option<Session>,
    pub arrival: Option<Arrival>,
    pub released: bool,
    /// Departure and arrival the user chose not to watch on this flight.
    pub skip: [bool; 2],
    /// Phase and running flag that side effects have already been run for.
    seen: Option<(Phase, bool)>,
    saved_at: u64,
    slept_ms: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    session: Session,
    phase: Phase,
    focus_ms: u64,
    phase_left_ms: u64,
    running: bool,
    paused: Option<Pause>,
    guarded: bool,
    /// Focus time at which each leg ends; see legs.rs.
    legs: [u64; legs::LEGS],
}

#[derive(Clone, Serialize)]
pub struct Snapshot {
    session: Option<View>,
    arrival: Option<Arrival>,
}

impl App {
    pub fn new(db: Db) -> Self {
        let settings = db.settings();
        let engine = Engine {
            session: db.load_active(),
            slept_ms: win::slept_ms(),
            ..Engine::default()
        };
        Self {
            db: Mutex::new(db),
            engine: Mutex::new(engine),
            settings: Mutex::new(settings),
            wake: Condvar::new(),
            audio: Mutex::new(audio::spawn()),
            guard: Guard::default(),
        }
    }

    pub fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }

    pub fn replace_settings(&self, s: Settings) {
        *self.settings.lock().unwrap() = s;
    }

    pub fn sound(&self, m: Msg) {
        let _ = self.audio.lock().unwrap().send(m);
    }
}

impl Engine {
    fn legs(&self, s: &Session, ceremony: bool) -> [u64; legs::LEGS] {
        legs::ends(s.plan.focus_ms, self.skip.map(|x| x || !ceremony))
    }

    /// Leaves out whichever end of the flight is being shown.
    pub fn skip(&mut self, now: u64) {
        if let Some(s) = &self.session {
            let at = legs::locate(&self.legs(s, true), s.position(now).focus_ms as f64).0;
            self.skip[(at >= legs::CRUISE) as usize] = true;
        }
    }

    pub fn with(&mut self, f: impl FnOnce(&mut Session)) -> Result<(), String> {
        self.session.as_mut().map(f).ok_or_else(|| "no-flight".into())
    }
}

/// Applies a change, then runs whatever follows from it.
pub fn step(
    app: &AppHandle,
    change: impl FnOnce(&mut Engine, u64) -> Result<(), String>,
) -> Result<Snapshot, String> {
    let st = app.state::<App>();
    let mut eng = st.engine.lock().unwrap();
    change(&mut eng, win::awake_ms())?;
    // The engine thread is told first: whatever could not be written, it will try again.
    let done = settle(app, &st, &mut eng);
    st.wake.notify_all();
    done?;
    Ok(view(&st, &eng))
}

pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let st = app.state::<App>();
        let mut eng = st.engine.lock().unwrap();
        loop {
            let wait = match settle(&app, &st, &mut eng) {
                Ok(None) => {
                    eng = st.wake.wait(eng).unwrap();
                    continue;
                }
                Ok(Some(ms)) => ms,
                // The flight could not be written. It is still in memory; retry.
                Err(_) => 5_000,
            };
            eng = st.wake.wait_timeout(eng, Duration::from_millis(wait)).unwrap().0;
        }
    });
}

fn view(st: &App, eng: &Engine) -> Snapshot {
    let guarded = guarded(st, eng);
    let ceremony = st.settings.lock().unwrap().ceremony;
    Snapshot {
        session: eng.session.as_ref().map(|s| {
            let at = s.position(win::awake_ms());
            View {
                session: s.clone(),
                phase: at.phase,
                focus_ms: at.focus_ms,
                phase_left_ms: at.phase_left_ms,
                running: s.running(),
                paused: s.paused(),
                guarded,
                legs: eng.legs(s, ceremony),
            }
        }),
        arrival: eng.arrival.clone(),
    }
}

fn guarded(st: &App, eng: &Engine) -> bool {
    let focusing = eng.session.as_ref().is_some_and(|s| {
        s.running()
            && matches!(
                s.position(win::awake_ms()).phase,
                Phase::Takeoff | Phase::Cruise | Phase::Landing
            )
    });
    focusing && !eng.released && st.settings.lock().unwrap().block.enabled
}

/// Brings everything in line with the session. Returns the milliseconds until
/// something next needs doing, or `None` when nothing will on its own.
fn settle(app: &AppHandle, st: &App, eng: &mut MutexGuard<Engine>) -> Result<Option<u64>, String> {
    let now = win::awake_ms();
    let slept = win::slept_ms();
    let woke = slept.saturating_sub(eng.slept_ms) > 2_000;
    eng.slept_ms = slept;

    if let Some(s) = eng.session.as_mut() {
        // Covers a sleep that the suspend notice missed.
        if woke {
            s.pause(now, Pause::Sleep);
        }
        s.advance(now);
    }

    let key = eng.session.as_ref().map(|s| (s.position(now).phase, s.running()));
    let changed = key != eng.seen;
    let (mut lost, mut unsaved) = (false, false);
    if let Some(s) = eng.session.clone() {
        let mut db = st.db.lock().unwrap();
        if s.finished() {
            let arrival = db.record(&s, wall()).map_err(|e| e.to_string())?;
            lost = arrival.is_none();
            eng.arrival = arrival;
            eng.session = None;
        } else if changed || now.saturating_sub(eng.saved_at) >= CHECKPOINT_MS {
            // A full disk must not stop the flight, which goes on in memory. Try again soon.
            match db.save_active(&s.checkpoint(now)) {
                Ok(()) => eng.saved_at = now,
                Err(e) => {
                    eprintln!("checkpoint: {e}");
                    eng.saved_at = 0;
                    unsaved = true;
                }
            }
        }
    }

    let set = st.settings();
    let volume = if set.muted { 0.0 } else { set.volume * set.volume };
    st.sound(Msg::Mix(set.mix.map(|g| g * volume)));
    st.sound(Msg::Mute(volume == 0.0));
    let loud = volume.sqrt();
    let on = |yes: bool| if yes { loud } else { 0.0 };
    st.sound(Msg::Parts(on(set.flight_sounds), on(set.effects)));
    st.sound(Msg::Flight(
        eng.session.as_ref().filter(|_| set.flight_sounds).map(|s| {
            let at = s.position(now);
            audio::Flight {
                ends: eng.legs(s, set.ceremony),
                focus_ms: at.focus_ms,
                moving: at.phase != Phase::Break,
            }
        }),
    ));
    st.sound(Msg::Play(eng.session.as_ref().is_some_and(Session::running)));

    let block = guarded(st, eng).then(|| set.block.clone());
    let (handle, lang) = (app.clone(), set.lang.clone());
    let quiet = Mutex::new(None::<std::time::Instant>);
    st.guard.set(block, move |what| {
        let _ = handle.emit("blocked", what);
        // Told once, then at most every half minute.
        let mut last = quiet.lock().unwrap();
        if last.is_none_or(|t| t.elapsed() > Duration::from_secs(30)) {
            *last = Some(std::time::Instant::now());
            toast(&handle, say(&lang, "blocked"), what);
        }
    });

    if changed {
        let before = eng.seen.map(|s| s.0);
        eng.seen = eng.session.as_ref().and(key);
        let (phase, _) = key.unwrap_or((Phase::Cancelled, false));
        let chime = match (before, phase) {
            (None, Phase::Boarding) => Some(Sound::Boarding),
            (Some(Phase::Boarding), Phase::Takeoff) => Some(Sound::Depart),
            (Some(Phase::Takeoff | Phase::Cruise | Phase::Landing), Phase::Break) => Some(Sound::Break),
            (Some(Phase::Break), Phase::Takeoff | Phase::Cruise | Phase::Landing) => Some(Sound::Boarding),
            (Some(_), Phase::Completed) if !lost => Some(Sound::Arrival),
            _ => None,
        };
        if let Some(c) = chime {
            if set.effects {
                st.sound(Msg::Chime(c, loud));
            }
            let key = match (c, before) {
                (Sound::Break, _) => Some("break"),
                (Sound::Boarding, Some(Phase::Break)) => Some("back"),
                (Sound::Arrival, _) => Some("arrival"),
                _ => None,
            };
            if let Some(k) = key.filter(|_| set.notify) {
                toast(app, say(&set.lang, k), say(&set.lang, &format!("{k}-body")));
            }
        }
        let snapshot = view(st, eng);
        let _ = app.emit("session", snapshot);
        shell::refresh_tray(app, &set.lang, eng.session.as_ref().map(Session::running));
    }

    Ok(eng.session.as_ref().filter(|s| s.running()).map(|s| {
        let left = s.position(now).phase_left_ms;
        let save = if unsaved {
            5_000
        } else {
            CHECKPOINT_MS.saturating_sub(now.saturating_sub(eng.saved_at))
        };
        // The clock ticks in milliseconds; one more avoids waking just short.
        left.min(save) + 1
    }))
}

pub fn save_now(app: &AppHandle) {
    let st = app.state::<App>();
    let eng = st.engine.lock().unwrap();
    if let Some(s) = eng.session.as_ref().filter(|s| !s.finished()) {
        let _ = st.db.lock().unwrap().save_active(&s.checkpoint(win::awake_ms()));
    }
}

/// Text for the tray tooltip, worked out only when the pointer is on it.
pub fn status_line(app: &AppHandle) -> String {
    let st = app.state::<App>();
    let eng = st.engine.lock().unwrap();
    let Some(s) = &eng.session else {
        return "FocusFlight".into();
    };
    let at = s.position(win::awake_ms());
    let left = (s.plan.focus_ms - at.focus_ms).div_ceil(60_000);
    let lang = st.settings().lang;
    let state = if at.phase == Phase::Break {
        say(&lang, "break")
    } else if s.running() {
        say(&lang, "left")
    } else {
        say(&lang, "paused")
    };
    format!(
        "{} → {}  {state} {left} min",
        s.plan.origin.iata, s.plan.dest.iata
    )
}

fn toast(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// The few strings Rust shows by itself. Everything else lives in the UI.
pub fn say(lang: &str, key: &str) -> &'static str {
    let (ja, en) = match key {
        "blocked" => ("着陸まで開けません", "Not available until you land"),
        "break" => ("休憩", "Break"),
        "break-body" => ("席を立って、体を伸ばしましょう。", "Stand up and stretch."),
        "back" => ("休憩が終わりました", "Break is over"),
        "back-body" => ("フライトを再開します。", "Your flight continues."),
        "arrival" => ("着陸しました", "You have landed"),
        "arrival-body" => (
            "おつかれさまでした。記録を保存しました。",
            "Well done. Your flight is saved.",
        ),
        "left" => ("残り", "Remaining"),
        "paused" => ("一時停止中 残り", "Paused, remaining"),
        "open" => ("開く", "Open"),
        "pause" => ("一時停止", "Pause"),
        "resume" => ("再開", "Resume"),
        "mini" => ("ミニタイマー", "Mini timer"),
        "quit" => ("終了", "Quit"),
        _ => ("", ""),
    };
    if lang == "en" { en } else { ja }
}
