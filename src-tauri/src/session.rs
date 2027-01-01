//! The focus session: a pure state machine. Every method takes `now`, a
//! monotonic millisecond clock, so tests drive time and sleep never counts.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Airport {
    pub iata: String,
    pub name: String,
    pub city: String,
    pub city_ja: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub origin: Airport,
    pub dest: Airport,
    pub distance_km: f64,
    pub focus_ms: u64,
    /// Focus per leg between breaks. Zero means one uninterrupted flight.
    pub round_ms: u64,
    pub break_ms: u64,
    pub task: String,
    pub category: String,
    pub aircraft: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Boarding,
    Takeoff,
    Cruise,
    Break,
    Landing,
    Completed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pause {
    User,
    Sleep,
    Restart,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Boarding,
    Flying,
    Paused(Pause),
    Completed,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub flight_no: String,
    pub seat: String,
    pub plan: Plan,
    /// Wall-clock seconds, for the log only. Never used to measure focus.
    pub departed_at: Option<i64>,
    /// Printed on the boarding pass: who flies, when it was issued, when it is due in. Wall-clock seconds.
    #[serde(default)]
    pub passenger: String,
    #[serde(default)]
    pub issued_at: i64,
    #[serde(default)]
    pub due_at: i64,
    status: Status,
    /// Timeline (focus plus breaks) banked before `running_since`.
    banked_ms: u64,
    #[serde(skip)]
    running_since: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub phase: Phase,
    pub focus_ms: u64,
    /// Until the next phase or break boundary.
    pub phase_left_ms: u64,
}

/// Seconds from boarding to departure on the printed pass. ticket.ts has the same.
const GATE_S: i64 = 120;

impl Plan {
    fn breaks(&self) -> u64 {
        if self.round_ms == 0 || self.break_ms == 0 || self.focus_ms == 0 {
            0
        } else {
            (self.focus_ms - 1) / self.round_ms
        }
    }

    pub fn timeline_ms(&self) -> u64 {
        self.focus_ms + self.breaks() * self.break_ms
    }

    /// Takeoff and landing each last a minute, or 5% of a short flight.
    fn edge_ms(&self) -> u64 {
        (self.focus_ms / 20).min(60_000)
    }

    fn locate(&self, t: u64) -> Position {
        let breaks = self.breaks();
        let (mut focus, mut to_break) = (t, u64::MAX);
        if breaks > 0 {
            let cycle = self.round_ms + self.break_ms;
            let leg = (t / cycle).min(breaks);
            let into = t - leg * cycle;
            if leg < breaks && into >= self.round_ms {
                return Position {
                    phase: Phase::Break,
                    focus_ms: (leg + 1) * self.round_ms,
                    phase_left_ms: cycle - into,
                };
            }
            focus = leg * self.round_ms + into;
            if leg < breaks {
                to_break = self.round_ms - into;
            }
        }
        let landing = self.focus_ms - self.edge_ms();
        let (phase, left) = if focus < self.edge_ms() {
            (Phase::Takeoff, self.edge_ms() - focus)
        } else if focus < landing {
            (Phase::Cruise, landing - focus)
        } else {
            (Phase::Landing, self.focus_ms.saturating_sub(focus))
        };
        Position {
            phase,
            focus_ms: focus,
            phase_left_ms: left.min(to_break),
        }
    }
}

impl Session {
    pub fn new(id: String, flight_no: String, seat: String, plan: Plan) -> Self {
        Self {
            id,
            flight_no,
            seat,
            plan,
            departed_at: None,
            passenger: String::new(),
            issued_at: 0,
            due_at: 0,
            status: Status::Boarding,
            banked_ms: 0,
            running_since: None,
        }
    }

    /// Prints the pass. It leaves `GATE_S` after boarding begins and is due after its focus and breaks.
    pub fn issue(mut self, passenger: String, wall: i64) -> Self {
        self.passenger = passenger;
        self.issued_at = wall;
        self.due_at = wall + GATE_S + (self.plan.timeline_ms() / 1000) as i64;
        self
    }

    fn timeline(&self, now: u64) -> u64 {
        let live = self.running_since.map_or(0, |t| now.saturating_sub(t));
        (self.banked_ms + live).min(self.plan.timeline_ms())
    }

    pub fn position(&self, now: u64) -> Position {
        let at = self.plan.locate(self.timeline(now));
        let phase = match self.status {
            Status::Boarding => Phase::Boarding,
            Status::Completed => Phase::Completed,
            Status::Cancelled => Phase::Cancelled,
            Status::Flying | Status::Paused(_) => at.phase,
        };
        Position { phase, ..at }
    }

    pub fn running(&self) -> bool {
        self.status == Status::Flying
    }

    pub fn finished(&self) -> bool {
        matches!(self.status, Status::Completed | Status::Cancelled)
    }

    pub fn completed(&self) -> bool {
        self.status == Status::Completed
    }

    pub fn paused(&self) -> Option<Pause> {
        match self.status {
            Status::Paused(why) => Some(why),
            _ => None,
        }
    }

    pub fn depart(&mut self, now: u64, wall: i64) {
        if self.status == Status::Boarding {
            self.status = Status::Flying;
            self.departed_at = Some(wall);
            self.running_since = Some(now);
        }
    }

    pub fn pause(&mut self, now: u64, why: Pause) {
        self.advance(now);
        if self.running() {
            self.bank(now);
            self.status = Status::Paused(why);
        }
    }

    pub fn resume(&mut self, now: u64) {
        if self.paused().is_some() {
            self.status = Status::Flying;
            self.running_since = Some(now);
        }
    }

    /// Ends early. A flight that has already landed stays completed.
    pub fn cancel(&mut self, now: u64) {
        self.advance(now);
        if !self.finished() {
            self.bank(now);
            self.status = Status::Cancelled;
        }
    }

    /// Moves to `Completed` once the timeline has run out.
    pub fn advance(&mut self, now: u64) {
        if self.running() && self.timeline(now) >= self.plan.timeline_ms() {
            self.bank(now);
            self.status = Status::Completed;
        }
    }

    fn bank(&mut self, now: u64) {
        self.banked_ms = self.timeline(now);
        self.running_since = None;
    }

    /// The form written to disk: progress so far, with no live clock in it.
    pub fn checkpoint(&self, now: u64) -> Self {
        let mut saved = self.clone();
        saved.bank(now);
        saved
    }

    /// Time while the app was not running is not focus, so a flight that was
    /// in the air comes back paused at its last checkpoint.
    pub fn recover(mut self) -> Self {
        if self.running() {
            self.status = Status::Paused(Pause::Restart);
        }
        self
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    const MIN: u64 = 60_000;

    pub fn airport(iata: &str, country: &str, lat: f64, lon: f64) -> Airport {
        Airport {
            iata: iata.into(),
            name: iata.into(),
            city: iata.into(),
            city_ja: String::new(),
            country: country.into(),
            lat,
            lon,
        }
    }

    pub fn plan(focus_min: u64, round_min: u64, break_min: u64) -> Plan {
        Plan {
            origin: airport("HND", "JP", 35.55, 139.79),
            dest: airport("CTS", "JP", 42.77, 141.69),
            distance_km: 820.0,
            focus_ms: focus_min * MIN,
            round_ms: round_min * MIN,
            break_ms: break_min * MIN,
            task: "Rust".into(),
            category: "code".into(),
            aircraft: "kamome".into(),
        }
    }

    fn flying(p: Plan) -> Session {
        let mut s = Session::new("a".into(), "KJ101".into(), "12A".into(), p);
        s.depart(1_000, 0);
        s
    }

    #[test]
    fn a_flight_goes_through_every_phase_in_order() {
        let mut s = Session::new("a".into(), "KJ101".into(), "12A".into(), plan(60, 0, 0));
        assert_eq!(s.position(9 * MIN).phase, Phase::Boarding);
        s.depart(10 * MIN, 0);
        let phase = |s: &Session, m: u64| s.position((10 + m) * MIN).phase;
        assert_eq!(phase(&s, 0), Phase::Takeoff);
        assert_eq!(phase(&s, 1), Phase::Cruise);
        assert_eq!(phase(&s, 58), Phase::Cruise);
        assert_eq!(phase(&s, 59), Phase::Landing);
        s.advance(70 * MIN);
        assert_eq!(phase(&s, 60), Phase::Completed);
        assert_eq!(s.position(999 * MIN).focus_ms, 60 * MIN);
    }

    #[test]
    fn paused_time_is_not_focus() {
        let mut s = flying(plan(60, 0, 0));
        s.pause(1_000 + 10 * MIN, Pause::User);
        assert_eq!(s.position(1_000 + 500 * MIN).focus_ms, 10 * MIN);
        s.resume(1_000 + 500 * MIN);
        assert_eq!(s.position(1_000 + 505 * MIN).focus_ms, 15 * MIN);
    }

    #[test]
    fn pomodoro_breaks_stop_focus_and_the_last_leg_has_none() {
        let s = flying(plan(50, 25, 5));
        assert_eq!(s.plan.timeline_ms(), 55 * MIN);
        let at = |m: u64| s.position(1_000 + m * MIN);
        assert_eq!((at(24).phase, at(24).phase_left_ms), (Phase::Cruise, MIN));
        assert_eq!((at(25).phase, at(25).focus_ms), (Phase::Break, 25 * MIN));
        assert_eq!((at(29).phase, at(29).focus_ms), (Phase::Break, 25 * MIN));
        assert_eq!((at(30).phase, at(30).focus_ms), (Phase::Cruise, 25 * MIN));
        assert_eq!((at(54).phase, at(54).focus_ms), (Phase::Landing, 49 * MIN));
    }

    #[test]
    fn boundaries_reported_to_the_engine_always_move_forward() {
        // The engine sleeps for `phase_left_ms`; a zero would spin.
        for p in [plan(1, 0, 0), plan(50, 25, 5), plan(51, 25, 5), plan(7, 2, 1)] {
            let total = p.timeline_ms();
            let mut s = flying(p);
            let (mut t, mut steps) = (0, 0);
            while !s.finished() {
                let left = s.position(1_000 + t).phase_left_ms;
                assert!(left > 0);
                t += left;
                steps += 1;
                s.advance(1_000 + t);
            }
            assert_eq!(t, total);
            assert!(steps < 20);
        }
    }

    #[test]
    fn a_crash_recovers_paused_at_the_checkpoint() {
        let s = flying(plan(60, 0, 0));
        let disk = serde_json::to_string(&s.checkpoint(1_000 + 20 * MIN)).unwrap();
        let mut back = serde_json::from_str::<Session>(&disk).unwrap().recover();
        assert_eq!(back.paused(), Some(Pause::Restart));
        // The new process has an unrelated clock.
        assert_eq!(back.position(5).focus_ms, 20 * MIN);
        back.resume(5);
        assert_eq!(back.position(5 + MIN).focus_ms, 21 * MIN);
    }

    #[test]
    fn recovery_leaves_boarding_and_paused_flights_alone() {
        let boarding = Session::new("a".into(), "KJ1".into(), "1A".into(), plan(25, 0, 0));
        assert_eq!(boarding.clone().recover(), boarding);
        let mut paused = flying(plan(25, 0, 0));
        paused.pause(2_000, Pause::User);
        assert_eq!(paused.clone().recover().paused(), Some(Pause::User));
    }

    #[test]
    fn ending_after_arrival_does_not_undo_it() {
        let mut s = flying(plan(25, 0, 0));
        s.cancel(1_000 + 26 * MIN);
        assert!(s.completed());
        let mut early = flying(plan(25, 0, 0));
        early.cancel(1_000 + 5 * MIN);
        assert!(early.finished() && !early.completed());
        assert_eq!(early.position(0).focus_ms, 5 * MIN);
    }

    #[test]
    fn repeated_or_out_of_order_commands_are_harmless() {
        let mut s = flying(plan(25, 0, 0));
        s.depart(1_000 + 5 * MIN, 99);
        assert_eq!(s.departed_at, Some(0));
        s.resume(1_000 + 6 * MIN);
        assert_eq!(s.position(1_000 + 7 * MIN).focus_ms, 7 * MIN);
        s.pause(1_000 + 8 * MIN, Pause::User);
        s.pause(1_000 + 9 * MIN, Pause::Sleep);
        assert_eq!(s.paused(), Some(Pause::User));
        assert_eq!(s.position(1_000 + 20 * MIN).focus_ms, 8 * MIN);
    }
}
