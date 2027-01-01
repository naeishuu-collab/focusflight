//! What the aircraft is doing at each moment of a flight, gate to gate.
//!
//! Focus time is block time: it starts when the aircraft is pushed back and ends
//! at the arrival gate. The legs only divide that time up for the pictures and
//! the sound. They never add to it, and nothing here can stop the clock.

pub const LEGS: usize = 10;

// The page has the same names, in the same order, in flight/path.ts.
pub const PUSHBACK: usize = 0;
pub const TAXI: usize = 1;
pub const ROLL: usize = 2;
pub const LIFTOFF: usize = 3;
pub const CLIMB: usize = 4;
pub const CRUISE: usize = 5;
pub const DESCENT: usize = 6;
pub const APPROACH: usize = 7;
pub const LANDING: usize = 8;
pub const ARRIVAL: usize = 9;

/// Seconds for each leg but the cruise: in a one-minute flight, and from 25 minutes up.
const SHORT: [f64; LEGS] = [2.0, 3.0, 7.0, 4.0, 7.0, 0.0, 6.0, 7.0, 6.0, 4.0];
const FULL: [f64; LEGS] = [25.0, 45.0, 32.0, 14.0, 240.0, 0.0, 240.0, 75.0, 34.0, 40.0];

/// The focus time at which each leg ends. `skip` drops the show at either end
/// and leaves the cruise in its place.
pub fn ends(focus_ms: u64, skip: [bool; 2]) -> [u64; LEGS] {
    let s = focus_ms as f64 / 1000.0;
    let k = ((s - 60.0) / (1500.0 - 60.0)).clamp(0.0, 1.0);
    let fit = (s / 60.0).min(1.0);
    let ms = |i: usize| {
        if skip[(i > CRUISE) as usize] {
            0
        } else {
            ((SHORT[i] + (FULL[i] - SHORT[i]) * k) * fit * 1000.0) as u64
        }
    };
    let mut out = [focus_ms; LEGS];
    let mut at = 0;
    for (i, end) in out.iter_mut().enumerate().take(CRUISE) {
        at += ms(i);
        *end = at;
    }
    let mut at = focus_ms;
    for i in (CRUISE + 1..LEGS).rev() {
        out[i] = at;
        at -= ms(i);
    }
    out[CRUISE] = at;
    out
}

/// The leg under way, and how far through it, 0 to 1.
pub fn locate(ends: &[u64; LEGS], focus_ms: f64) -> (usize, f32) {
    let i = ends.iter().position(|e| focus_ms < *e as f64).unwrap_or(ARRIVAL);
    let from = if i == 0 { 0 } else { ends[i - 1] } as f64;
    let len = ends[i] as f64 - from;
    (
        i,
        if len > 0.0 {
            ((focus_ms - from) / len).clamp(0.0, 1.0) as f32
        } else {
            1.0
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: u64 = 60_000;

    #[test]
    fn every_length_of_flight_has_every_leg_in_order_and_ends_on_time() {
        for m in [1, 2, 5, 15, 25, 50, 90, 720] {
            let e = ends(m * MIN, [false; 2]);
            assert_eq!(e[ARRIVAL], m * MIN, "{m} min must not be stretched");
            assert!(e.windows(2).all(|w| w[0] < w[1]), "{m} min: {e:?}");
            assert!(e[0] > 0);
        }
    }

    #[test]
    fn short_flights_get_a_short_show_and_long_ones_are_mostly_cruise() {
        let cruise = |m: u64| {
            let e = ends(m * MIN, [false; 2]);
            (e[CRUISE] - e[CLIMB]) as f64 / (m * MIN) as f64
        };
        assert!(cruise(1) > 0.2 && cruise(1) < 0.3);
        assert!(cruise(25) > 0.45);
        assert!(cruise(60) > 0.75);
        assert!(cruise(180) > 0.9);
    }

    #[test]
    fn skipping_leaves_the_cruise_and_the_time_alone() {
        let e = ends(25 * MIN, [true, false]);
        assert_eq!(locate(&e, 0.0).0, CRUISE);
        assert_eq!(locate(&e, 24.9 * MIN as f64).0, ARRIVAL);
        let e = ends(25 * MIN, [true, true]);
        assert_eq!(locate(&e, 24.9 * MIN as f64).0, CRUISE);
        assert_eq!(e[ARRIVAL], 25 * MIN);
    }

    #[test]
    fn progress_runs_from_zero_to_one_within_each_leg() {
        let e = ends(25 * MIN, [false; 2]);
        assert_eq!(locate(&e, 0.0), (PUSHBACK, 0.0));
        for i in 1..LEGS {
            assert_eq!(locate(&e, e[i - 1] as f64), (i, 0.0));
            assert!(locate(&e, e[i] as f64 - 1.0).1 > 0.99);
        }
        assert_eq!(locate(&e, 9e12), (ARRIVAL, 1.0));
    }
}
