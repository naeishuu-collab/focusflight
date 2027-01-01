//! SQLite storage. One connection, owned by Rust, outside the install folder.

use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, backup, named_params, params};
use serde::{Deserialize, Serialize};

use crate::geo;
use crate::rewards::{self, Totals};
use crate::session::{Airport, Session};
use crate::settings::Settings;

const AIRPORTS: &str = include_str!("../assets/airports.tsv");
/// Bump when airports.tsv changes so existing databases pick it up.
const AIRPORTS_VERSION: &str = "1";
const SCHEMA_VERSION: i64 = 1;
/// Flights cut shorter than this are not worth a log entry.
const MIN_RECORD_MS: u64 = 60_000;

type Res<T> = rusqlite::Result<T>;

pub struct Db {
    conn: Connection,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Flight {
    pub id: String,
    pub flight_no: String,
    pub seat: String,
    pub origin: Airport,
    pub dest: Airport,
    pub distance_km: f64,
    pub flown_km: f64,
    pub task: String,
    pub category: String,
    pub aircraft: String,
    pub planned_ms: i64,
    pub focus_ms: i64,
    pub completed: bool,
    pub departed_at: i64,
    pub ended_at: i64,
    pub miles: i64,
    /// From the printed pass. Empty and 0 for flights older than it.
    pub passenger: String,
    pub issued_at: i64,
    pub due_at: i64,
}

/// What the arrival screen celebrates.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Arrival {
    pub flight: Flight,
    pub tier_before: &'static str,
    pub tier: &'static str,
    pub unlocked: Vec<&'static str>,
}

#[derive(Default, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Filter {
    pub text: String,
    pub category: String,
    /// Local dates, `YYYY-MM-DD`, inclusive. Empty means open.
    pub from: String,
    pub to: String,
    pub limit: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub today_ms: i64,
    pub week_ms: i64,
    pub month_ms: i64,
    pub year_ms: i64,
    /// Focus per hour, weekday, day of month or month, for the chosen range.
    pub buckets: Vec<i64>,
    pub categories: Vec<(String, i64)>,
    pub tasks: Vec<(String, i64)>,
    pub totals: Totals,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub totals: Totals,
    pub tier: &'static str,
    pub tiers: [(&'static str, i64); 4],
    /// (key, progress, target, unlocked at)
    pub achievements: Vec<(&'static str, i64, i64, Option<i64>)>,
    pub cities: Vec<(Airport, i64)>,
    pub since: Option<i64>,
}

pub fn wall() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

fn airport(r: &Row, at: usize) -> Res<Airport> {
    Ok(Airport {
        iata: r.get(at)?,
        name: r.get(at + 1)?,
        city: r.get(at + 2)?,
        city_ja: r.get(at + 3)?,
        country: r.get(at + 4)?,
        lat: r.get(at + 5)?,
        lon: r.get(at + 6)?,
    })
}

/// Apart from `flights`, so that the version before this one can still write its records after a rollback.
const PASSES_SQL: &str = "CREATE TABLE IF NOT EXISTS passes(id TEXT PRIMARY KEY, passenger TEXT NOT NULL,
    issued_at INTEGER NOT NULL, due_at INTEGER NOT NULL) WITHOUT ROWID";

const FLIGHT_SQL: &str = "SELECT f.id, f.flight_no, f.seat,
    o.iata, o.name, o.city, o.city_ja, o.country, o.lat, o.lon,
    d.iata, d.name, d.city, d.city_ja, d.country, d.lat, d.lon,
    f.distance_km, f.flown_km, f.task, f.category, f.aircraft,
    f.planned_ms, f.focus_ms, f.completed, f.departed_at, f.ended_at, f.miles,
    COALESCE(p.passenger, ''), COALESCE(p.issued_at, 0), COALESCE(p.due_at, 0)
    FROM flights f LEFT JOIN passes p ON p.id = f.id JOIN airports o ON o.iata = f.origin JOIN airports d ON d.iata = f.dest";

fn flight(r: &Row) -> Res<Flight> {
    Ok(Flight {
        id: r.get(0)?,
        flight_no: r.get(1)?,
        seat: r.get(2)?,
        origin: airport(r, 3)?,
        dest: airport(r, 10)?,
        distance_km: r.get(17)?,
        flown_km: r.get(18)?,
        task: r.get(19)?,
        category: r.get(20)?,
        aircraft: r.get(21)?,
        planned_ms: r.get(22)?,
        focus_ms: r.get(23)?,
        completed: r.get(24)?,
        departed_at: r.get(25)?,
        ended_at: r.get(26)?,
        miles: r.get(27)?,
        passenger: r.get(28)?,
        issued_at: r.get(29)?,
        due_at: r.get(30)?,
    })
}

/// `%` and `_` typed by the user are plain characters, not wildcards.
fn like(text: &str) -> String {
    let t = text.trim();
    let mut out = String::from("%");
    for c in t.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

impl Db {
    pub fn open(path: &Path) -> Res<Self> {
        Self::init(Connection::open(path)?)
    }

    fn init(mut conn: Connection) -> Res<Self> {
        conn.busy_timeout(Duration::from_secs(3))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let tx = conn.transaction()?;
        if version < 1 {
            tx.execute_batch(
                "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
                 CREATE TABLE airports(iata TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL,
                    city_ja TEXT NOT NULL, country TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
                    large INTEGER NOT NULL) WITHOUT ROWID;
                 CREATE TABLE flights(id TEXT PRIMARY KEY, flight_no TEXT NOT NULL, seat TEXT NOT NULL,
                    origin TEXT NOT NULL REFERENCES airports, dest TEXT NOT NULL REFERENCES airports,
                    distance_km REAL NOT NULL, flown_km REAL NOT NULL, task TEXT NOT NULL,
                    category TEXT NOT NULL, aircraft TEXT NOT NULL, planned_ms INTEGER NOT NULL,
                    focus_ms INTEGER NOT NULL, completed INTEGER NOT NULL, departed_at INTEGER NOT NULL,
                    ended_at INTEGER NOT NULL, miles INTEGER NOT NULL);
                 CREATE INDEX flights_departed ON flights(departed_at);
                 CREATE TABLE achievements(key TEXT PRIMARY KEY, unlocked_at INTEGER NOT NULL) WITHOUT ROWID;",
            )?;
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        tx.execute(PASSES_SQL, [])?;
        tx.commit()?;
        let mut db = Self { conn };
        if db.meta("airports")?.as_deref() != Some(AIRPORTS_VERSION) {
            db.seed_airports()?;
        }
        Ok(db)
    }

    fn seed_airports(&mut self) -> Res<()> {
        let tx = self.conn.transaction()?;
        {
            // Upsert: rows that old flights point at are never removed.
            let mut put = tx.prepare(
                "INSERT INTO airports VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(iata) DO UPDATE SET
                 name=?2, city=?3, city_ja=?4, country=?5, lat=?6, lon=?7, large=?8",
            )?;
            for line in AIRPORTS.lines() {
                let f: Vec<&str> = line.split('\t').collect();
                let num = |i: usize| f[i].parse::<f64>().unwrap_or(0.0);
                put.execute(params![
                    f[0],
                    f[1],
                    f[2],
                    f[3],
                    f[4],
                    num(5),
                    num(6),
                    num(7) as i64
                ])?;
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO meta VALUES('airports', ?1)",
            [AIRPORTS_VERSION],
        )?;
        tx.commit()
    }

    fn meta(&self, key: &str) -> Res<Option<String>> {
        self.conn
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
            .optional()
    }

    fn set_meta(&self, key: &str, value: &str) -> Res<()> {
        self.conn
            .execute("INSERT OR REPLACE INTO meta VALUES(?1, ?2)", [key, value])?;
        Ok(())
    }

    pub fn settings(&self) -> Settings {
        let raw = self.meta("settings").ok().flatten().unwrap_or_default();
        serde_json::from_str::<Settings>(&raw).unwrap_or_default().clean()
    }

    pub fn save_settings(&self, s: &Settings) -> Res<()> {
        self.set_meta("settings", &serde_json::to_string(s).unwrap_or_default())
    }

    pub fn new_id(&self) -> Res<String> {
        self.conn
            .query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))
    }

    // --- Session in progress ---------------------------------------------

    pub fn save_active(&self, s: &Session) -> Res<()> {
        self.set_meta("active", &serde_json::to_string(s).unwrap_or_default())
    }

    pub fn load_active(&self) -> Option<Session> {
        let raw = self.meta("active").ok().flatten()?;
        serde_json::from_str::<Session>(&raw).ok().map(Session::recover)
    }

    pub fn clear_active(&self) -> Res<()> {
        self.conn.execute("DELETE FROM meta WHERE key = 'active'", [])?;
        Ok(())
    }

    /// Writes a finished flight once, however often it is called. Returns
    /// `None` when the flight was too short to keep.
    pub fn record(&mut self, s: &Session, ended_at: i64) -> Res<Option<Arrival>> {
        let focus = s.position(0).focus_ms;
        let done = s.completed();
        if focus < MIN_RECORD_MS {
            self.clear_active()?;
            return Ok(None);
        }
        let before = self.totals()?;
        let p = &s.plan;
        let flown = p.distance_km * (focus as f64 / p.focus_ms as f64).min(1.0);
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO flights VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![
                s.id,
                s.flight_no,
                s.seat,
                p.origin.iata,
                p.dest.iata,
                p.distance_km,
                flown,
                p.task,
                p.category,
                p.aircraft,
                p.focus_ms as i64,
                focus as i64,
                done,
                s.departed_at.unwrap_or(ended_at),
                ended_at,
                rewards::miles(focus, done)
            ],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO passes VALUES(?1,?2,?3,?4)",
            params![s.id, s.passenger, s.issued_at, s.due_at],
        )?;
        tx.execute("DELETE FROM meta WHERE key = 'active'", [])?;
        tx.commit()?;
        let after = self.totals()?;
        let mut unlocked = Vec::new();
        for (key, have, need) in rewards::achievements(&after) {
            if have >= need
                && self.conn.execute(
                    "INSERT OR IGNORE INTO achievements VALUES(?1, ?2)",
                    params![key, ended_at],
                )? == 1
            {
                unlocked.push(key);
            }
        }
        let flight = self
            .conn
            .query_row(&format!("{FLIGHT_SQL} WHERE f.id = ?1"), [&s.id], flight)?;
        Ok(Some(Arrival {
            flight,
            tier_before: rewards::tier(before.miles),
            tier: rewards::tier(after.miles),
            unlocked,
        }))
    }

    // --- Airports ----------------------------------------------------------

    pub fn airport(&self, iata: &str) -> Res<Airport> {
        self.conn.query_row(
            "SELECT iata, name, city, city_ja, country, lat, lon FROM airports WHERE iata = ?1",
            [iata],
            |r| airport(r, 0),
        )
    }

    pub fn search_airports(&self, text: &str) -> Res<Vec<Airport>> {
        let text = text.trim();
        let mut q = self.conn.prepare_cached(
            "SELECT iata, name, city, city_ja, country, lat, lon FROM airports
             WHERE iata LIKE :like ESCAPE '\\' OR city LIKE :like ESCAPE '\\'
                OR city_ja LIKE :like ESCAPE '\\' OR name LIKE :like ESCAPE '\\'
             ORDER BY iata = upper(:text) DESC, city LIKE :text || '%' DESC, city_ja != '' DESC, large DESC, city
             LIMIT 12",
        )?;
        q.query_map(named_params! {":like": like(text), ":text": text}, |r| {
            airport(r, 0)
        })?
        .collect()
    }

    /// Airports whose real block time is closest to the focus time, best first.
    pub fn destinations(&self, origin: &Airport, minutes: u32) -> Res<Vec<Airport>> {
        let mut q = self.conn.prepare_cached(
            "SELECT iata, name, city, city_ja, country, lat, lon FROM airports WHERE large = 1 OR city_ja != ''",
        )?;
        let mut near: Vec<(u32, Airport)> = q
            .query_map([], |r| airport(r, 0))?
            .collect::<Res<Vec<_>>>()?
            .into_iter()
            .filter_map(|a| {
                let km = geo::distance_km((origin.lat, origin.lon), (a.lat, a.lon));
                // Well-known cities win unless they are an hour further off.
                let obscure = if a.city_ja.is_empty() { 60 } else { 0 };
                (km > 100.0).then(|| (geo::block_minutes(km).abs_diff(minutes) + obscure, a))
            })
            .collect();
        near.sort_by_key(|n| n.0);
        near.truncate(24);
        Ok(near.into_iter().map(|n| n.1).collect())
    }

    // --- Log and statistics --------------------------------------------------

    pub fn flights(&self, f: &Filter) -> Res<Vec<Flight>> {
        let mut q = self.conn.prepare_cached(&format!(
            "{FLIGHT_SQL} WHERE (:text = '%%' OR f.task LIKE :text ESCAPE '\\' OR f.flight_no LIKE :text ESCAPE '\\'
                OR o.iata LIKE :text ESCAPE '\\' OR o.city LIKE :text ESCAPE '\\' OR o.city_ja LIKE :text ESCAPE '\\'
                OR d.iata LIKE :text ESCAPE '\\' OR d.city LIKE :text ESCAPE '\\' OR d.city_ja LIKE :text ESCAPE '\\')
               AND (:cat = '' OR f.category = :cat)
               AND (:from = '' OR date(f.departed_at, 'unixepoch', 'localtime') >= :from)
               AND (:to = '' OR date(f.departed_at, 'unixepoch', 'localtime') <= :to)
             ORDER BY f.departed_at DESC LIMIT :limit"
        ))?;
        let limit = if f.limit > 0 { f.limit } else { 500 };
        q.query_map(
            named_params! {":text": like(&f.text), ":cat": f.category, ":from": f.from, ":to": f.to, ":limit": limit},
            flight,
        )?
        .collect()
    }

    pub fn recent_tasks(&self) -> Res<Vec<String>> {
        let mut q = self.conn.prepare_cached(
            "SELECT task FROM flights WHERE task != '' GROUP BY task ORDER BY max(departed_at) DESC LIMIT 8",
        )?;
        q.query_map([], |r| r.get(0))?.collect()
    }

    pub fn totals(&self) -> Res<Totals> {
        let mut t = self.conn.query_row(
            "SELECT count(*), ifnull(sum(completed), 0), ifnull(sum(focus_ms), 0), ifnull(sum(flown_km), 0.0),
                    ifnull(sum(miles), 0), ifnull(max(focus_ms * completed), 0),
                    ifnull(sum(completed AND h BETWEEN 4 AND 6), 0),
                    ifnull(sum(completed AND (h >= 22 OR h < 4)), 0)
             FROM (SELECT *, CAST(strftime('%H', departed_at, 'unixepoch', 'localtime') AS INTEGER) h FROM flights)",
            [],
            |r| {
                Ok(Totals {
                    flights: r.get(0)?,
                    completed: r.get(1)?,
                    focus_ms: r.get(2)?,
                    flown_km: r.get(3)?,
                    miles: r.get(4)?,
                    longest_ms: r.get(5)?,
                    dawn: r.get(6)?,
                    night: r.get(7)?,
                    ..Totals::default()
                })
            },
        )?;
        (t.cities, t.countries) = self.conn.query_row(
            "SELECT count(DISTINCT a.city || a.country), count(DISTINCT a.country)
             FROM flights f JOIN airports a ON a.iata = f.dest WHERE f.completed",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        const DAY: &str = "CAST(julianday(date(X, 'unixepoch', 'localtime')) + 0.5 AS INTEGER)";
        let mut q = self.conn.prepare_cached(&format!(
            "SELECT DISTINCT {} FROM flights ORDER BY 1",
            DAY.replace('X', "departed_at")
        ))?;
        let days = q.query_map([], |r| r.get(0))?.collect::<Res<Vec<i64>>>()?;
        let today = self
            .conn
            .query_row(&format!("SELECT {}", DAY.replace('X', "?1")), [wall()], |r| {
                r.get(0)
            })?;
        (t.streak, t.best_streak) = rewards::streaks(&days, today);
        Ok(t)
    }

    /// `range` is day, week, month or year, always the current one.
    pub fn stats(&self, range: &str) -> Res<Stats> {
        // Local start of each period, as unix seconds. Weeks start on Monday.
        let start = |mods: &str| -> Res<i64> {
            self.conn.query_row(
                &format!("SELECT CAST(strftime('%s', ?1, 'unixepoch', 'localtime', 'start of day'{mods}, 'utc') AS INTEGER)"),
                [wall()],
                |r| r.get(0),
            )
        };
        let day = start("")?;
        let week = start(", '-6 days', 'weekday 1'")?;
        let month = start(", 'start of month'")?;
        let year = start(", 'start of year'")?;
        let since = |t: i64| -> Res<i64> {
            self.conn.query_row(
                "SELECT ifnull(sum(focus_ms), 0) FROM flights WHERE departed_at >= ?1",
                [t],
                |r| r.get(0),
            )
        };
        let (from, unit, size) = match range {
            "day" => (day, "strftime('%H', departed_at, 'unixepoch', 'localtime')", 24),
            "month" => {
                let days: i64 = self.conn.query_row(
                    "SELECT CAST(strftime('%d', ?1, 'unixepoch', 'localtime', 'start of month', '+1 month', '-1 day') AS INTEGER)",
                    [wall()],
                    |r| r.get(0),
                )?;
                (
                    month,
                    "strftime('%d', departed_at, 'unixepoch', 'localtime') - 1",
                    days as usize,
                )
            }
            "year" => (
                year,
                "strftime('%m', departed_at, 'unixepoch', 'localtime') - 1",
                12,
            ),
            _ => (
                week,
                "(strftime('%w', departed_at, 'unixepoch', 'localtime') + 6) % 7",
                7,
            ),
        };
        let mut buckets = vec![0; size];
        let mut q = self.conn.prepare_cached(&format!(
            "SELECT CAST({unit} AS INTEGER), sum(focus_ms) FROM flights WHERE departed_at >= ?1 GROUP BY 1"
        ))?;
        for row in q.query_map([from], |r| Ok((r.get::<_, i64>(0)?, r.get(1)?)))? {
            let (i, ms) = row?;
            if let Some(b) = buckets.get_mut(i as usize) {
                *b = ms;
            }
        }
        let group = |col: &str| -> Res<Vec<(String, i64)>> {
            self.conn
                .prepare_cached(&format!(
                    "SELECT {col}, sum(focus_ms) FROM flights WHERE departed_at >= ?1 GROUP BY 1 ORDER BY 2 DESC LIMIT 8"
                ))?
                .query_map([from], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect()
        };
        Ok(Stats {
            today_ms: since(day)?,
            week_ms: since(week)?,
            month_ms: since(month)?,
            year_ms: since(year)?,
            buckets,
            categories: group("category")?,
            tasks: group("task")?,
            totals: self.totals()?,
        })
    }

    pub fn member(&self) -> Res<Member> {
        let totals = self.totals()?;
        let mut achievements = Vec::new();
        for (key, have, need) in rewards::achievements(&totals) {
            let at = self
                .conn
                .query_row(
                    "SELECT unlocked_at FROM achievements WHERE key = ?1",
                    [key],
                    |r| r.get(0),
                )
                .optional()?;
            achievements.push((key, have, need, at));
        }
        let cities = self
            .conn
            .prepare_cached(
                "SELECT a.iata, a.name, a.city, a.city_ja, a.country, a.lat, a.lon, count(*)
                 FROM flights f JOIN airports a ON a.iata = f.dest WHERE f.completed
                 GROUP BY a.iata ORDER BY a.country, a.city",
            )?
            .query_map([], |r| Ok((airport(r, 0)?, r.get(7)?)))?
            .collect::<Res<Vec<_>>>()?;
        let since = self
            .conn
            .query_row("SELECT min(departed_at) FROM flights", [], |r| r.get(0))?;
        Ok(Member {
            tier: rewards::tier(totals.miles),
            tiers: rewards::TIERS,
            totals,
            achievements,
            cities,
            since,
        })
    }

    // --- Backup --------------------------------------------------------------

    pub fn backup_to(&self, path: &Path) -> Result<(), String> {
        let mut out = Connection::open(path).map_err(|e| e.to_string())?;
        backup::Backup::new(&self.conn, &mut out)
            .and_then(|b| b.run_to_completion(256, Duration::ZERO, None))
            .map_err(|e| e.to_string())
    }

    /// Replaces everything with the backup, after checking that it is one of
    /// ours. A bad file leaves the current data untouched.
    pub fn restore_from(&mut self, path: &Path) -> Result<(), String> {
        let from =
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
        let version: i64 = from
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(|_| "not-a-backup")?;
        let intact: String = from
            .pragma_query_value(None, "quick_check", |r| r.get(0))
            .map_err(|_| "not-a-backup")?;
        let ours = from
            .prepare(
                "SELECT id, flight_no, seat, origin, dest, distance_km, flown_km, task, category, aircraft,
                planned_ms, focus_ms, completed, departed_at, ended_at, miles FROM flights",
            )
            .and_then(|_| from.prepare("SELECT iata, name, city, city_ja, country, lat, lon FROM airports"))
            .and_then(|_| from.prepare("SELECT key, unlocked_at FROM achievements"))
            .is_ok();
        if !ours || intact != "ok" || !(1..=SCHEMA_VERSION).contains(&version) {
            return Err("not-a-backup".into());
        }
        backup::Backup::new(&from, &mut self.conn)
            .and_then(|b| b.run_to_completion(256, Duration::ZERO, None))
            .map_err(|e| e.to_string())?;
        // Backups from before the printed pass have no such table.
        self.conn.execute(PASSES_SQL, []).map_err(|e| e.to_string())?;
        // A flight that was in the air when the backup was made is stale.
        self.clear_active().map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Pause;
    use crate::session::tests::plan;

    const MIN: u64 = 60_000;

    fn db() -> Db {
        Db::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn flown(db: &Db, focus_min: u64, flown_min: u64, departed: i64) -> Session {
        let mut s = Session::new(
            db.new_id().unwrap(),
            "KJ101".into(),
            "12A".into(),
            plan(focus_min, 0, 0),
        );
        s.depart(0, departed);
        s.cancel(flown_min * MIN);
        s
    }

    #[test]
    fn a_flight_is_recorded_once_and_leaves_no_active_session() {
        let mut db = db();
        let s = flown(&db, 25, 25, wall());
        db.save_active(&s).unwrap();
        assert!(db.record(&s, wall()).unwrap().is_some());
        assert!(db.record(&s, wall()).unwrap().is_some());
        assert_eq!(db.totals().unwrap().flights, 1);
        assert_eq!(db.totals().unwrap().miles, 300);
        assert!(db.load_active().is_none());
    }

    #[test]
    fn the_printed_pass_is_kept_with_the_flight() {
        let mut db = db();
        let mut s =
            Session::new("x".into(), "KJ1".into(), "1A".into(), plan(60, 25, 5)).issue("Yamada".into(), 1000);
        // Two breaks of five minutes.
        assert_eq!(s.due_at, 1000 + 120 + 70 * 60);
        s.depart(0, 1030);
        s.cancel(20 * MIN);
        let f = db.record(&s, 2230).unwrap().unwrap().flight;
        assert_eq!(
            (f.passenger.as_str(), f.issued_at, f.due_at),
            ("Yamada", 1000, s.due_at)
        );
    }

    #[test]
    fn a_backup_from_before_the_printed_pass_still_restores() {
        let dir = std::env::temp_dir().join(format!("ff-old-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("old.db");
        let mut old = Db::open(&file).unwrap();
        let s = flown(&old, 25, 25, wall());
        old.record(&s, wall()).unwrap();
        old.conn.execute("DROP TABLE passes", []).unwrap();
        drop(old);
        let mut db = db();
        db.restore_from(&file).unwrap();
        let list = db.flights(&Filter::default()).unwrap();
        assert_eq!((list.len(), list[0].issued_at), (1, 0));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_diverted_flight_counts_what_was_flown() {
        let mut db = db();
        let short = flown(&db, 60, 15, wall());
        let a = db.record(&short, wall()).unwrap().unwrap();
        assert!(!a.flight.completed);
        assert_eq!(a.flight.focus_ms, 15 * MIN as i64);
        assert_eq!(a.flight.flown_km, 205.0);
        assert_eq!(a.flight.miles, 150);
        assert_eq!(db.totals().unwrap().cities, 0);
    }

    #[test]
    fn a_flight_under_a_minute_is_dropped() {
        let mut db = db();
        let mut s = Session::new("x".into(), "KJ1".into(), "1A".into(), plan(25, 0, 0));
        s.depart(0, 0);
        s.cancel(MIN - 1);
        db.save_active(&s).unwrap();
        assert!(db.record(&s, 60).unwrap().is_none());
        assert_eq!(db.totals().unwrap().flights, 0);
        assert!(db.load_active().is_none());
    }

    #[test]
    fn an_interrupted_flight_comes_back_paused() {
        let db = db();
        let mut s = Session::new("x".into(), "KJ1".into(), "1A".into(), plan(25, 0, 0));
        s.depart(0, 0);
        db.save_active(&s.checkpoint(7 * MIN)).unwrap();
        let back = db.load_active().unwrap();
        assert_eq!(back.paused(), Some(Pause::Restart));
        assert_eq!(back.position(0).focus_ms, 7 * MIN);
    }

    #[test]
    fn achievements_unlock_once_and_tiers_report_the_step() {
        let mut db = db();
        let s = flown(&db, 250, 250, wall());
        let first = db.record(&s, wall()).unwrap().unwrap();
        assert!(first.unlocked.contains(&"first") && first.unlocked.contains(&"longhaul"));
        assert_eq!((first.tier_before, first.tier), ("stratus", "altocumulus"));
        let s = flown(&db, 25, 25, wall());
        let second = db.record(&s, wall()).unwrap().unwrap();
        assert!(!second.unlocked.contains(&"first"));
    }

    #[test]
    fn search_finds_codes_cities_and_japanese_names() {
        let db = db();
        let top = |q: &str| db.search_airports(q).unwrap()[0].iata.clone();
        assert_eq!(top("hnd"), "HND");
        assert_eq!(top("札幌"), "CTS");
        assert_eq!(top("Helsinki"), "HEL");
        assert!(db.search_airports("%").unwrap().is_empty());
        assert!(
            db.search_airports("'; DROP TABLE airports; --")
                .unwrap()
                .is_empty()
        );
        assert!(db.airport("HND").is_ok());
    }

    #[test]
    fn suggested_destinations_fit_the_focus_time() {
        let db = db();
        let hnd = db.airport("HND").unwrap();
        let near = db.destinations(&hnd, 90).unwrap();
        assert!(near.iter().all(|a| a.iata != "HND"));
        for a in &near {
            let km = geo::distance_km((hnd.lat, hnd.lon), (a.lat, a.lon));
            assert!(geo::block_minutes(km).abs_diff(90) < 30, "{}", a.iata);
        }
        assert_eq!(db.destinations(&hnd, 5).unwrap().len(), 24);
    }

    #[test]
    fn stats_split_by_period() {
        let mut db = db();
        for (min, ago) in [(30, 0), (60, 400)] {
            let s = flown(&db, min, min, wall() - ago * 86_400);
            db.record(&s, wall()).unwrap();
        }
        for (range, len) in [("day", 24), ("week", 7), ("year", 12)] {
            let s = db.stats(range).unwrap();
            assert_eq!(s.buckets.len(), len);
            assert_eq!(s.buckets.iter().sum::<i64>(), 30 * MIN as i64, "{range}");
        }
        let s = db.stats("month").unwrap();
        assert!((28..=31).contains(&s.buckets.len()));
        assert_eq!((s.today_ms, s.year_ms), (30 * MIN as i64, 30 * MIN as i64));
        assert_eq!(s.totals.focus_ms, 90 * MIN as i64);
        assert_eq!(s.totals.streak, 1);
    }

    #[test]
    fn log_filters_combine() {
        let mut db = db();
        let s = flown(&db, 25, 25, wall());
        db.record(&s, wall()).unwrap();
        let n = |text: &str, category: &str, to: &str| {
            let f = Filter {
                text: text.into(),
                category: category.into(),
                to: to.into(),
                ..Filter::default()
            };
            db.flights(&f).unwrap().len()
        };
        assert_eq!(n("", "", ""), 1);
        assert_eq!(n("札幌", "code", ""), 1);
        assert_eq!(n("札幌", "read", ""), 0);
        assert_eq!(n("", "", "2000-01-01"), 0);
    }

    #[test]
    fn backups_round_trip_and_bad_files_change_nothing() {
        let dir = std::env::temp_dir().join(format!("ff-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (good, bad) = (dir.join("good.db"), dir.join("bad.db"));
        let mut db = db();
        let s = flown(&db, 25, 25, wall());
        db.record(&s, wall()).unwrap();
        db.backup_to(&good).unwrap();

        std::fs::write(&bad, "not a database, just some text that is long enough").unwrap();
        assert!(db.restore_from(&bad).is_err());
        assert_eq!(db.totals().unwrap().flights, 1);

        let mut fresh = Db::open(&dir.join("fresh.db")).unwrap();
        fresh.restore_from(&good).unwrap();
        assert_eq!(fresh.totals().unwrap().flights, 1);
        drop(fresh);
        // Data survives closing and reopening, which is what an update does.
        let again = Db::open(&dir.join("fresh.db")).unwrap();
        assert_eq!(again.totals().unwrap().flights, 1);
        drop(again);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
