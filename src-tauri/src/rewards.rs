//! Miles, tiers and achievements. Miles follow focus time, not distance, so a
//! far destination earns nothing extra.

use serde::Serialize;

pub fn miles(focus_ms: u64, completed: bool) -> i64 {
    let base = (focus_ms / 60_000) as i64 * 10;
    if completed { base * 6 / 5 } else { base }
}

/// Tiers are clouds, lowest first: (key, miles needed).
pub const TIERS: [(&str, i64); 4] = [
    ("stratus", 0),
    ("altocumulus", 3_000),
    ("cirrus", 15_000),
    ("noctilucent", 50_000),
];

pub fn tier(miles: i64) -> &'static str {
    TIERS.iter().rev().find(|t| miles >= t.1).unwrap_or(&TIERS[0]).0
}

#[derive(Default, Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub flights: i64,
    pub completed: i64,
    pub focus_ms: i64,
    pub flown_km: f64,
    pub miles: i64,
    pub cities: i64,
    pub countries: i64,
    pub longest_ms: i64,
    pub best_streak: i64,
    pub streak: i64,
    pub dawn: i64,
    pub night: i64,
}

/// (key, progress, target)
pub fn achievements(t: &Totals) -> [(&'static str, i64, i64); 15] {
    let hours = t.focus_ms / 3_600_000;
    [
        ("first", t.completed, 1),
        ("ten", t.completed, 10),
        ("fifty", t.completed, 50),
        ("hours10", hours, 10),
        ("hours50", hours, 50),
        ("hours100", hours, 100),
        ("streak3", t.best_streak, 3),
        ("streak7", t.best_streak, 7),
        ("streak30", t.best_streak, 30),
        ("countries5", t.countries, 5),
        ("countries20", t.countries, 20),
        ("equator", t.flown_km as i64, 40_075),
        ("longhaul", t.longest_ms / 60_000, 180),
        ("dawn", t.dawn, 1),
        ("night", t.night, 1),
    ]
}

/// Current and best run of consecutive days. `days` is ascending and unique.
pub fn streaks(days: &[i64], today: i64) -> (i64, i64) {
    let (mut best, mut run, mut last) = (0, 0, i64::MIN);
    for &d in days {
        run = if d == last.wrapping_add(1) { run + 1 } else { 1 };
        best = best.max(run);
        last = d;
    }
    // Today may still be ahead, so yesterday keeps the run alive.
    let current = if last == today || last == today - 1 {
        run
    } else {
        0
    };
    (current, best)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn miles_reward_whole_minutes_and_completion() {
        assert_eq!(miles(25 * 60_000, true), 300);
        assert_eq!(miles(25 * 60_000, false), 250);
        assert_eq!(miles(59_999, true), 0);
    }

    #[test]
    fn tiers_change_exactly_at_the_threshold() {
        assert_eq!(tier(0), "stratus");
        assert_eq!(tier(2_999), "stratus");
        assert_eq!(tier(3_000), "altocumulus");
        assert_eq!(tier(1_000_000), "noctilucent");
    }

    #[test]
    fn streaks_survive_until_the_end_of_the_next_day() {
        assert_eq!(streaks(&[], 100), (0, 0));
        assert_eq!(streaks(&[98, 99, 100], 100), (3, 3));
        assert_eq!(streaks(&[98, 99], 100), (2, 2));
        assert_eq!(streaks(&[97, 98], 100), (0, 2));
        assert_eq!(streaks(&[90, 91, 92, 100], 100), (1, 3));
    }
}
