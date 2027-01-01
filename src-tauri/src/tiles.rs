//! Pictures and heights of the real Earth, as map tiles.
//!
//! The page asks for a tile by kind and number and never sees a URL. Tiles come
//! from a capped store on disk and, only when the user has turned it on, from the
//! public services listed in docs/geodata.md. Nothing here touches the flight:
//! a tile that does not come is simply not drawn.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::Relaxed};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::db::wall;
use crate::net::{Failure, Got, Net};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Photo,
    Height,
    Night,
    Map,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Tile(pub Kind, pub u32, pub u32, pub u32);

const MB: u64 = 1 << 20;
/// How many tiles a route may ask for ahead of time. The services are free for all; this keeps one flight modest.
const MOST: usize = 6_000;
/// Requests to one service at a time, whoever asks.
const LINES: u32 = 4;
/// Threads that fetch ahead of the flight.
const CREW: u32 = 3;
const MAP: &str = "https://tiles.openfreemap.org/planet";

fn host(url: &str) -> &str {
    url.split('/').nth(2).unwrap_or("")
}

impl Tile {
    fn whole(&self) -> bool {
        let Tile(kind, z, x, y) = *self;
        let top = match kind {
            Kind::Photo => 17,
            Kind::Height => 13,
            Kind::Night => 8,
            Kind::Map => 14,
        };
        z <= top && x < 1 << z && y < 1 << z
    }

    /// Whether the tile lies around Japan, where the national survey has air photographs.
    fn japan(&self) -> bool {
        let Tile(_, z, x, y) = *self;
        let n = f64::from(1u32 << z);
        let lon = (f64::from(x) + 0.5) / n * 360.0 - 180.0;
        let lat = (std::f64::consts::PI * (1.0 - 2.0 * (f64::from(y) + 0.5) / n))
            .sinh()
            .atan()
            .to_degrees();
        (24.0..45.7).contains(&lat) && (122.8..146.0).contains(&lon)
            // Not Korea, the Russian coast or the open sea to the south west.
            && !(lon < 129.0 && lat > 34.0)
            && !(lon < 139.0 && lat > 38.5)
    }

    /// Where to fetch it. None when nobody has it.
    fn url(&self, map: &str) -> Option<String> {
        let Tile(kind, z, x, y) = *self;
        Some(match kind {
            Kind::Photo if z >= 14 && self.japan() => {
                format!("https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg")
            }
            Kind::Photo if z <= 8 => format!(
                "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg"
            ),
            // Ten metres a pixel is all that Sentinel-2 sees. The 2016 edition is CC BY; later ones forbid commercial use.
            Kind::Photo if z <= 14 => format!(
                "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg"
            ),
            Kind::Photo => return None,
            Kind::Height => {
                format!("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png")
            }
            Kind::Night => format!(
                "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png"
            ),
            Kind::Map => map
                .replace("{z}", &z.to_string())
                .replace("{x}", &x.to_string())
                .replace("{y}", &y.to_string()),
        })
    }

    /// NASA sends its night picture with `no-store`, so it lives in memory only.
    fn kept(&self) -> bool {
        self.0 != Kind::Night
    }

    /// Whether its service lets a route be fetched ahead (docs/geodata.md). EOX says so only for paying
    /// users and OpenFreeMap sets its own quota, so those are fetched while flying and then kept.
    fn ahead(&self) -> bool {
        match self.0 {
            Kind::Photo => self.1 <= 8 || self.1 >= 14 && self.japan(),
            Kind::Height => true,
            Kind::Night | Kind::Map => false,
        }
    }

    /// Typical size on the wire, measured over cities, fields and sea.
    fn guess(&self) -> u64 {
        match self.0 {
            Kind::Photo => 18_000,
            Kind::Height => 70_000,
            Kind::Night => 90_000,
            Kind::Map => 160_000,
        }
    }

    /// A login page or an error note must never be stored as a picture.
    fn sound(&self, b: &[u8]) -> bool {
        match self.0 {
            Kind::Photo => b.starts_with(&[0xff, 0xd8]) || b.starts_with(b"\x89PNG"),
            Kind::Height | Kind::Night => b.starts_with(b"\x89PNG") || b.starts_with(&[0xff, 0xd8]),
            Kind::Map => !b.starts_with(b"<") && !b.starts_with(b"{"),
        }
    }
}

// --- The store -----------------------------------------------------------------

pub struct Store {
    db: Connection,
    path: PathBuf,
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let make = || -> rusqlite::Result<Connection> {
            let db = Connection::open(path)?;
            // Only copies live here, so speed goes before surviving a power cut.
            db.execute_batch(
                "PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF;
                 DROP TABLE IF EXISTS tile;
                 CREATE TABLE IF NOT EXISTS tiles(id INTEGER PRIMARY KEY, used INTEGER NOT NULL, until INTEGER NOT NULL, bytes BLOB NOT NULL);
                 CREATE INDEX IF NOT EXISTS tiles_used ON tiles(used);",
            )?;
            db.query_row("SELECT count(*) FROM tiles", [], |r| r.get::<_, i64>(0))?;
            Ok(db)
        };
        let db = make().or_else(|_| {
            let _ = std::fs::remove_file(path);
            make()
        })?;
        Ok(Self {
            db,
            path: path.into(),
        })
    }

    fn id(t: Tile) -> i64 {
        let Tile(kind, z, x, y) = t;
        (kind as i64) << 58 | i64::from(z) << 52 | i64::from(x) << 26 | i64::from(y)
    }

    /// The bytes and whether they are still fresh. Empty means the service has no such tile. Times are in seconds.
    pub fn get(&self, t: Tile, now: i64) -> Option<(Vec<u8>, bool)> {
        let (used, until, bytes): (i64, i64, Vec<u8>) = self
            .db
            .query_row(
                "SELECT used, until, bytes FROM tiles WHERE id=?1",
                [Self::id(t)],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .ok()??;
        // By the hour is fine enough to know what is old, and spares the disk.
        if now - used > 3_600 {
            let _ = self
                .db
                .execute("UPDATE tiles SET used=?2 WHERE id=?1", params![Self::id(t), now]);
        }
        Some((bytes, now < until))
    }

    pub fn has(&self, t: Tile, now: i64) -> bool {
        self.db
            .query_row(
                "SELECT 1 FROM tiles WHERE id=?1 AND until>?2",
                params![Self::id(t), now],
                |_| Ok(()),
            )
            .is_ok()
    }

    /// Keeps a tile, dropping the ones unused for longest so the file never passes `limit`.
    pub fn put(&self, t: Tile, bytes: &[u8], now: i64, keep: u32, limit: u64) {
        self.shrink(limit.saturating_sub(bytes.len() as u64 + 64 * 1024));
        let _ = self.db.execute(
            "INSERT OR REPLACE INTO tiles(id, used, until, bytes) VALUES(?1, ?2, ?3, ?4)",
            params![Self::id(t), now, now + i64::from(keep), bytes],
        );
    }

    pub fn size(&self) -> u64 {
        std::fs::metadata(&self.path).map_or(0, |m| m.len())
    }

    /// Lets the oldest go until the file is no larger than `limit`, with some room to spare.
    pub fn shrink(&self, limit: u64) {
        if self.size() <= limit {
            return;
        }
        let goal = limit - limit / 16;
        while self.size() > goal {
            let gone = self.db.execute(
                "DELETE FROM tiles WHERE id IN (SELECT id FROM tiles ORDER BY used LIMIT 64)",
                [],
            );
            // incremental_vacuum hands back one page per row read.
            let freed = self.db.prepare("PRAGMA incremental_vacuum").and_then(|mut s| {
                let mut rows = s.query([])?;
                while rows.next()?.is_some() {}
                Ok(())
            });
            if freed.is_err() || gone.unwrap_or(0) == 0 {
                return;
            }
        }
    }

    pub fn clear(&self) -> rusqlite::Result<()> {
        self.db.execute_batch("DELETE FROM tiles; VACUUM;")
    }
}

// --- Fetching --------------------------------------------------------------------

pub struct Tiles {
    store: Mutex<Option<Store>>,
    net: Net,
    online: AtomicBool,
    limit: AtomicU64,
    received: AtomicU64,
    /// After a failure a service is left alone for a while; the others go on.
    quiet: Mutex<HashMap<String, Instant>>,
    map: Mutex<Option<String>>,
    /// Goes up when the user goes offline or clears the store. What was asked for before is neither sent nor kept.
    era: AtomicU32,
    /// Requests under way at each service.
    lines: (Mutex<HashMap<String, u32>>, Condvar),
    /// Tiles still to fetch ahead, and how many threads are at it. `turn` marks the list they belong to.
    jobs: Mutex<VecDeque<Tile>>,
    crew: AtomicU32,
    turn: AtomicU32,
    done: AtomicU32,
    of: AtomicU32,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    bytes: u64,
    /// Bytes received since the app started.
    received: u64,
    done: u32,
    of: u32,
    /// The last try to reach a service failed, and it is being left alone.
    away: bool,
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
pub struct Estimate {
    tiles: usize,
    bytes: u64,
}

impl Tiles {
    /// Without a writable folder the app still flies, over the built-in Earth.
    pub fn new(path: &Path) -> Self {
        Self {
            store: Mutex::new(
                Store::open(path)
                    .map_err(|e| eprintln!("no tile store: {e}"))
                    .ok(),
            ),
            net: Net::default(),
            online: AtomicBool::new(false),
            limit: AtomicU64::new(512 * MB),
            received: AtomicU64::new(0),
            quiet: Mutex::default(),
            map: Mutex::new(None),
            era: AtomicU32::new(0),
            lines: Default::default(),
            jobs: Mutex::default(),
            crew: AtomicU32::new(0),
            turn: AtomicU32::new(0),
            done: AtomicU32::new(0),
            of: AtomicU32::new(0),
        }
    }

    pub fn settings(&self, online: bool, cache_mb: u32) {
        self.online.store(online, Relaxed);
        self.limit.store(u64::from(cache_mb) * MB, Relaxed);
        if !online {
            self.era.fetch_add(1, Relaxed);
            self.cancel();
        }
        if let Some(s) = &*self.store.lock().unwrap() {
            s.shrink(u64::from(cache_mb) * MB);
        }
    }

    fn stored<T>(&self, f: impl FnOnce(&Store) -> T) -> Option<T> {
        self.store.lock().unwrap().as_ref().map(f)
    }

    fn away(&self, host: Option<&str>) -> bool {
        let now = Instant::now();
        self.quiet
            .lock()
            .unwrap()
            .iter()
            .any(|(h, t)| *t > now && host.is_none_or(|x| x == h))
    }

    /// The bytes; empty when there is no such tile; an error when it cannot be had now.
    pub fn tile(&self, t: Tile) -> Result<Vec<u8>, &'static str> {
        if !t.whole() {
            return Err("no such tile");
        }
        let era = self.era.load(Relaxed);
        let have = match self.stored(|s| s.get(t, wall())).flatten() {
            Some((b, true)) => return Ok(b),
            old => old.map(|o| o.0),
        };
        match self.ask(t, era) {
            // Past its date, but better than nothing.
            Err(e) => have.ok_or(e),
            new => new,
        }
    }

    fn ask(&self, t: Tile, era: u32) -> Result<Vec<u8>, &'static str> {
        if !self.online.load(Relaxed) {
            return Err("offline");
        }
        let map = if t.0 == Kind::Map {
            self.map_url(era)?
        } else {
            String::new()
        };
        let Some(url) = t.url(&map) else { return Ok(vec![]) };
        if self.away(Some(host(&url))) {
            return Err("away");
        }
        let (bytes, keep) = match self.fetch(&url, era) {
            Ok(g) if t.sound(&g.bytes) || g.bytes.is_empty() => (g.bytes, g.keep),
            Ok(_) => return Err("not a tile"),
            Err(Failure::None) => (vec![], Some(30 * 86_400)),
            Err(Failure::Away) => return Err("away"),
        };
        if let Some(keep) = keep.filter(|_| t.kept()) {
            // Looked at under the store's lock, so nothing slips in behind a clearing.
            self.stored(|s| {
                if self.era.load(Relaxed) == era {
                    s.put(t, &bytes, wall(), keep, self.limit.load(Relaxed));
                }
            });
        }
        Ok(bytes)
    }

    /// One request, once there is a line free and only while it is still wanted.
    fn fetch(&self, url: &str, era: u32) -> Result<Got, Failure> {
        let (busy, free) = &self.lines;
        let name = host(url);
        let full = |b: &mut HashMap<String, u32>| b.get(name).is_some_and(|n| *n >= LINES);
        *free
            .wait_while(busy.lock().unwrap(), full)
            .unwrap()
            .entry(name.into())
            .or_default() += 1;
        let got = if self.era.load(Relaxed) == era && self.online.load(Relaxed) {
            self.net.get(url)
        } else {
            Err(Failure::None)
        };
        *busy.lock().unwrap().get_mut(name).unwrap() -= 1;
        free.notify_all();
        match &got {
            Ok(g) => {
                self.received.fetch_add(g.bytes.len() as u64, Relaxed);
            }
            Err(Failure::Away) => {
                self.quiet
                    .lock()
                    .unwrap()
                    .insert(host(url).into(), Instant::now() + Duration::from_secs(20));
            }
            Err(Failure::None) => {}
        }
        got
    }

    /// The building map moves to a new address with each weekly edition.
    fn map_url(&self, era: u32) -> Result<String, &'static str> {
        let mut map = self.map.lock().unwrap();
        if let Some(u) = &*map {
            return Ok(u.clone());
        }
        if self.away(Some(host(MAP))) {
            return Err("away");
        }
        #[derive(Deserialize)]
        struct Index {
            tiles: Vec<String>,
        }
        let b = self.fetch(MAP, era).map_err(|_| "away")?.bytes;
        let url = serde_json::from_slice::<Index>(&b)
            .ok()
            .and_then(|i| i.tiles.into_iter().next())
            .filter(|u| u.starts_with("https://tiles.openfreemap.org/"))
            .ok_or("no map")?;
        *map = Some(url.clone());
        Ok(url)
    }

    // --- Ahead of the flight ---

    fn missing(&self, tiles: Vec<Tile>) -> Vec<Tile> {
        let mut want: Vec<Tile> = tiles
            .into_iter()
            .filter(|t| t.whole() && t.ahead())
            .take(MOST)
            .collect();
        self.stored(|s| want.retain(|t| !s.has(*t, wall())));
        want
    }

    pub fn estimate(&self, tiles: Vec<Tile>) -> Estimate {
        let want = self.missing(tiles);
        Estimate {
            tiles: want.len(),
            bytes: want.iter().map(Tile::guess).sum(),
        }
    }

    pub fn cancel(&self) {
        self.turn.fetch_add(1, Relaxed);
        self.jobs.lock().unwrap().clear();
        self.of.store(0, Relaxed);
        self.done.store(0, Relaxed);
    }

    pub fn info(&self) -> Info {
        Info {
            bytes: self.stored(Store::size).unwrap_or(0),
            received: self.received.load(Relaxed),
            done: self.done.load(Relaxed),
            of: self.of.load(Relaxed),
            away: self.away(None),
        }
    }

    pub fn clear(&self) -> Result<(), String> {
        self.era.fetch_add(1, Relaxed);
        self.cancel();
        self.stored(Store::clear)
            .unwrap_or(Ok(()))
            .map_err(|e| e.to_string())
    }
}

/// Fetches a route's tiles in the background, telling the page now and then. However often it is
/// started and stopped there is one list and one small crew.
pub fn preload(app: &AppHandle, tiles: Vec<Tile>) {
    let t = app.state::<Tiles>();
    t.cancel();
    let want = t.missing(tiles);
    t.of.store(want.len() as u32, Relaxed);
    *t.jobs.lock().unwrap() = want.into();
    while t.crew.fetch_add(1, Relaxed) < CREW {
        let app = app.clone();
        std::thread::spawn(move || {
            let t = app.state::<Tiles>();
            t.work(|| {
                let _ = app.emit("tiles", t.info());
            });
        });
    }
    t.crew.fetch_sub(1, Relaxed);
}

impl Tiles {
    /// One of the crew: takes tiles from the list until it is empty.
    fn work(&self, tell: impl Fn()) {
        loop {
            // Leaving is settled under the list's lock, so a new list always finds the crew or a free place in it.
            let (tile, turn) = {
                let mut jobs = self.jobs.lock().unwrap();
                let Some(tile) = jobs.pop_front() else {
                    self.crew.fetch_sub(1, Relaxed);
                    return;
                };
                (tile, self.turn.load(Relaxed))
            };
            // A dropped line pauses the work; it does not end it.
            let mut tries = 0;
            while self.tile(tile) == Err("away") && tries < 6 && self.turn.load(Relaxed) == turn {
                tries += 1;
                std::thread::sleep(Duration::from_secs(21));
            }
            if self.turn.load(Relaxed) == turn {
                let (done, of) = (self.done.fetch_add(1, Relaxed) + 1, self.of.load(Relaxed));
                if done.is_multiple_of((of / 100).max(1)) || done == of {
                    tell();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(name: &str) -> Store {
        let p = std::env::temp_dir().join(format!("ff-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        Store::open(&p).unwrap()
    }

    #[test]
    fn the_store_never_passes_its_limit_and_drops_the_oldest() {
        let s = store("lru");
        let limit = 4 * MB;
        for i in 0..400u32 {
            s.put(
                Tile(Kind::Photo, 12, i, 7),
                &vec![i as u8; 30_000],
                i64::from(i) * 4_000,
                60,
                limit,
            );
            assert!(s.size() <= limit, "{} after {i}", s.size());
        }
        assert!(!s.has(Tile(Kind::Photo, 12, 0, 7), 0));
        assert_eq!(s.get(Tile(Kind::Photo, 12, 399, 7), 0).unwrap().0.len(), 30_000);
        s.shrink(MB);
        assert!(s.size() <= MB);
        s.clear().unwrap();
        assert!(s.size() < 64 * 1024);
        let p = s.path.clone();
        drop(s);
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn looking_at_a_tile_keeps_it() {
        let s = store("used");
        let hour = 3_601;
        for i in 0..100u32 {
            s.put(
                Tile(Kind::Height, 10, i, 1),
                &[1; 20_000],
                hour * i64::from(i),
                60,
                8 * MB,
            );
        }
        s.get(Tile(Kind::Height, 10, 0, 1), hour * 200);
        s.shrink(MB);
        assert!(s.has(Tile(Kind::Height, 10, 0, 1), 0));
        assert!(!s.has(Tile(Kind::Height, 10, 1, 1), 0));
        let p = s.path.clone();
        drop(s);
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn a_broken_file_is_replaced() {
        let p = std::env::temp_dir().join(format!("ff-broken-{}.db", std::process::id()));
        std::fs::write(&p, vec![7u8; 9000]).unwrap();
        assert_eq!(Store::open(&p).unwrap().get(Tile(Kind::Map, 1, 0, 0), 0), None);
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn every_kind_has_its_own_place_and_source() {
        let haneda = Tile(Kind::Photo, 14, 14553, 6459);
        assert!(haneda.url("").unwrap().contains("gsi.go.jp"));
        // Heathrow has nothing finer than the satellite, and the wide picture is the same everywhere.
        assert!(
            Tile(Kind::Photo, 14, 8171, 5450)
                .url("")
                .unwrap()
                .contains("eox.at")
        );
        assert_eq!(Tile(Kind::Photo, 16, 32686, 21800).url(""), None);
        assert!(
            Tile(Kind::Photo, 12, 3638, 1614)
                .url("")
                .unwrap()
                .contains("eox.at")
        );
        assert!(
            Tile(Kind::Map, 14, 1, 2)
                .url("https://m/{z}/{x}/{y}")
                .unwrap()
                .ends_with("/14/1/2")
        );
        let ids: std::collections::HashSet<i64> = [Kind::Photo, Kind::Height, Kind::Night, Kind::Map]
            .iter()
            .flat_map(|k| [Tile(*k, 3, 1, 2), Tile(*k, 3, 2, 1), Tile(*k, 4, 1, 2)])
            .map(Store::id)
            .collect();
        assert_eq!(ids.len(), 12);
        assert!(!Tile(Kind::Photo, 3, 8, 0).whole() && !Tile(Kind::Photo, 18, 0, 0).whole());
    }

    #[test]
    fn offline_never_asks_the_network() {
        let p = std::env::temp_dir().join(format!("ff-off-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let t = Tiles::new(&p);
        let a = Tile(Kind::Photo, 8, 227, 100);
        assert_eq!(t.tile(a), Err("offline"));
        t.stored(|s| s.put(a, b"\xff\xd8kept", wall(), 600, MB));
        assert_eq!(t.tile(a).unwrap(), b"\xff\xd8kept");
        assert_eq!(
            t.estimate(vec![
                a,
                Tile(Kind::Photo, 8, 228, 100),
                Tile(Kind::Photo, 40, 0, 0)
            ]),
            Estimate {
                tiles: 1,
                bytes: 18_000
            }
        );
        assert_eq!(t.info().received, 0);
        drop(t);
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn an_old_tile_is_shown_only_when_no_new_one_can_be_had() {
        let p = std::env::temp_dir().join(format!("ff-old-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let (t, a) = (Tiles::new(&p), Tile(Kind::Photo, 8, 227, 100));
        t.stored(|s| s.put(a, b"\xff\xd8old", 1, 60, MB));
        assert_eq!(
            t.estimate(vec![a]).tiles,
            1,
            "past its date, so it would be fetched again"
        );
        assert_eq!(
            t.tile(a).unwrap(),
            b"\xff\xd8old",
            "offline there is nothing better"
        );
        drop(t);
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn nothing_is_sent_once_the_user_has_gone_offline() {
        let p = std::env::temp_dir().join(format!("ff-era-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let t = Tiles::new(&p);
        t.settings(true, 256);
        let era = t.era.load(Relaxed);
        t.settings(false, 256);
        t.settings(true, 256);
        // A request from before the change finds that it is no longer wanted.
        assert_eq!(t.fetch("https://no-such-host.invalid/x", era), Err(Failure::None));
        assert!(!t.away(None), "it never reached the line");
        assert!(t.lines.0.lock().unwrap().values().all(|n| *n == 0));
        drop(t);
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn the_crew_empties_its_list_and_goes_home() {
        let p = std::env::temp_dir().join(format!("ff-crew-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let t = Tiles::new(&p);
        t.of.store(3, Relaxed);
        *t.jobs.lock().unwrap() = (0..3).map(|i| Tile(Kind::Photo, 8, i, 1)).collect();
        t.crew.store(1, Relaxed);
        let told = std::cell::Cell::new(0);
        t.work(|| told.set(told.get() + 1));
        assert_eq!((t.info().done, told.get(), t.crew.load(Relaxed)), (3, 3, 0));
        drop(t);
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn only_what_a_service_allows_is_fetched_ahead_or_kept() {
        let ahead = |k, z, x, y| Tile(k, z, x, y).ahead();
        assert!(
            ahead(Kind::Photo, 14, 14553, 6459)
                && ahead(Kind::Photo, 8, 1, 1)
                && ahead(Kind::Height, 12, 1, 1)
        );
        assert!(!ahead(Kind::Photo, 12, 3638, 1614) && !ahead(Kind::Photo, 14, 8171, 5450));
        assert!(!ahead(Kind::Map, 14, 14553, 6459) && !ahead(Kind::Night, 8, 1, 1));
        assert!(!Tile(Kind::Night, 8, 1, 1).kept());
        assert_eq!(host("https://a.example/x/y"), "a.example");
    }

    #[test]
    fn pages_that_are_not_tiles_are_refused() {
        assert!(!Tile(Kind::Photo, 1, 0, 0).sound(b"<!DOCTYPE html>"));
        assert!(!Tile(Kind::Map, 1, 0, 0).sound(b"<html>"));
        assert!(Tile(Kind::Height, 1, 0, 0).sound(b"\x89PNG\r\n"));
    }
}
