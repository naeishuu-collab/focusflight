//! Great-circle maths and the block-time estimate used to suggest routes.

const EARTH_KM: f64 = 6371.0;

pub fn distance_km(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (la, lb) = (a.0.to_radians(), b.0.to_radians());
    let dlat = lb - la;
    let dlon = (b.1 - a.1).to_radians();
    let h = (dlat / 2.0).sin().powi(2) + la.cos() * lb.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * EARTH_KM * h.sqrt().min(1.0).asin()
}

/// Typical gate-to-gate minutes: 30 for climb, descent and taxi, then 840 km/h.
pub fn block_minutes(km: f64) -> u32 {
    (30.0 + km / 14.0).round() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    const HND: (f64, f64) = (35.5497, 139.787);
    const JFK: (f64, f64) = (40.6394, -73.7793);

    #[test]
    fn known_routes_match_published_distances() {
        // Published great-circle distances: HND-JFK 10,870 km, HND-CTS 820 km.
        assert!((distance_km(HND, JFK) - 10_870.0).abs() < 60.0);
        assert!((distance_km(HND, (42.7748, 141.6904)) - 820.0).abs() < 10.0);
    }

    #[test]
    fn edge_cases_are_finite() {
        assert_eq!(distance_km(HND, HND), 0.0);
        let half_way_round = distance_km((0.0, 0.0), (0.0, 180.0));
        assert!((half_way_round - 20_015.0).abs() < 1.0);
        // Crossing the date line is short, not a trip round the world.
        assert!(distance_km((0.0, 179.0), (0.0, -179.0)) < 223.0);
    }

    #[test]
    fn block_time_is_plausible() {
        assert_eq!(block_minutes(820.0), 89);
        assert_eq!(block_minutes(10_870.0), 806);
    }
}
