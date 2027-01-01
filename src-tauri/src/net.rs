//! HTTPS GET through the system's own client, so its TLS, proxies and certificates apply.

#[cfg_attr(windows, path = "net_win.rs")]
#[cfg_attr(target_os = "macos", path = "net_mac.rs")]
mod os;
pub use os::Net;

const LARGEST: usize = 8 << 20;

#[derive(Debug, PartialEq)]
pub enum Failure {
    /// The service answered that it has no such thing.
    None,
    /// No line, or a service that is busy or refusing.
    Away,
}

/// What came, and for how many seconds it may be kept: none when the service forbids it.
#[derive(Debug, PartialEq)]
pub struct Got {
    pub bytes: Vec<u8>,
    pub keep: Option<u32>,
}

/// Reads `Cache-Control`. A service that says nothing is asked again after a month.
fn keep(header: &str) -> Option<u32> {
    let h = header.to_ascii_lowercase();
    let mut parts = h.split(',').map(str::trim);
    // `no-cache` asks for a check before every use, which a flight without a line could not make.
    if parts
        .clone()
        .any(|p| matches!(p, "no-store" | "private" | "no-cache" | "must-revalidate"))
    {
        return None;
    }
    let age = parts.find_map(|p| p.strip_prefix("max-age=")?.parse::<u32>().ok());
    Some(age.unwrap_or(30 * 86_400))
}

impl Net {
    pub fn get(&self, url: &str) -> Result<Got, Failure> {
        let (host, path) = url
            .strip_prefix("https://")
            .and_then(|u| u.split_once('/'))
            .ok_or(Failure::None)?;
        // For tests: a computer whose line has gone.
        if std::env::var_os("FOCUSFLIGHT_NO_LINE").is_some() {
            return Err(Failure::Away);
        }
        self.fetch(host, path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_and_a_dead_host_is_away() {
        let n = Net::default();
        assert_eq!(n.get("http://example.com/x"), Err(Failure::None));
        assert_eq!(n.get("https://no-such-host.invalid/x"), Err(Failure::Away));
    }

    #[test]
    fn a_service_says_how_long_its_answer_may_be_kept() {
        assert_eq!(keep("public, max-age=259200"), Some(259_200));
        assert_eq!(keep("no-store, max-age=60"), None);
        assert_eq!(keep("no-cache"), None);
        assert_eq!(keep("max-age=60, must-revalidate"), None);
        assert_eq!(keep(""), Some(30 * 86_400));
    }

    /// Needs a line. Run with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn a_real_tile_arrives() {
        let n = Net::default();
        let b = n
            .get("https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/14/14553/6459.jpg")
            .unwrap()
            .bytes;
        let blue = n.get("https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/3/3/7.jpg");
        println!("NASA lets its picture be kept for {:?} s", blue.unwrap().keep);
        assert!(b.starts_with(&[0xff, 0xd8]));
        assert_eq!(
            n.get("https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/14/1/1.jpg"),
            Err(Failure::None)
        );
    }
}
