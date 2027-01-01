use serde::{Deserialize, Serialize};

/// Minutes of focus in one flight. The page offers the same range.
pub const FOCUS_MIN: u32 = 5;
pub const FOCUS_MAX: u32 = 240;

/// Every field has a default, so settings from older versions still load.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String,
    pub lang: String,
    pub home: String,
    /// Printed on the boarding pass. Stays on this computer.
    pub passenger: String,
    pub focus_min: u32,
    pub round_min: u32,
    pub break_min: u32,
    pub show_elapsed: bool,
    pub volume: f32,
    pub muted: bool,
    /// Chimes.
    pub effects: bool,
    /// Engines that follow the flight, flaps, gear, touchdown, the terminal.
    pub flight_sounds: bool,
    pub paper: bool,
    /// Cabin, engine, rain, white, brown.
    pub mix: [f32; 5],
    pub notify: bool,
    pub quality: String,
    pub fps: u32,
    /// Show the departure and arrival. Off keeps the cruise from start to end.
    pub ceremony: bool,
    /// The crew's words on screen as each part of the flight begins.
    pub announce: bool,
    /// Less movement in the pictures, on top of the Windows setting.
    pub calm: bool,
    /// The view last chosen, kept because the page is thrown away mid-flight.
    pub view: String,
    /// `online` lets the app fetch pictures and heights of the real Earth. Off until the user asks.
    pub earth: String,
    /// The most disk the fetched tiles may take, in megabytes.
    pub cache_mb: u32,
    pub autostart: bool,
    pub block: Block,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Block {
    pub enabled: bool,
    /// When true, `apps` lists the only apps allowed during a flight.
    pub allow_only: bool,
    /// Executable names, lowercase, such as `discord.exe`.
    pub apps: Vec<String>,
    /// Domains, lowercase, such as `youtube.com`.
    pub sites: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            lang: "ja".into(),
            home: "HND".into(),
            passenger: String::new(),
            focus_min: 25,
            round_min: 25,
            break_min: 5,
            show_elapsed: false,
            volume: 0.5,
            muted: false,
            effects: true,
            flight_sounds: true,
            paper: true,
            mix: [0.7, 0.3, 0.0, 0.0, 0.0],
            notify: true,
            quality: "auto".into(),
            fps: 30,
            ceremony: true,
            announce: true,
            calm: false,
            view: "window".into(),
            earth: "offline".into(),
            cache_mb: 512,
            autostart: false,
            block: Block::default(),
        }
    }
}

impl Settings {
    /// Settings arrive from the UI and from restored backups, so clamp them.
    pub fn clean(mut self) -> Self {
        self.volume = unit(self.volume);
        self.mix = self.mix.map(unit);
        self.fps = if self.fps >= 60 { 60 } else { 30 };
        self.quality = match self.quality.as_str() {
            // Names used before version 2.
            "low" => "eco".into(),
            "high" => "cinematic".into(),
            "eco" | "balanced" | "cinematic" => self.quality,
            _ => "auto".into(),
        };
        if self.earth != "online" {
            self.earth = "offline".into();
        }
        self.passenger = self.passenger.trim().chars().take(30).collect();
        self.cache_mb = self.cache_mb.clamp(256, 5120);
        self.focus_min = self.focus_min.clamp(FOCUS_MIN, FOCUS_MAX);
        self.round_min = self.round_min.clamp(5, 120);
        self.break_min = self.break_min.clamp(1, 60);
        self.block.apps = tidy(self.block.apps, |a| a);
        self.block.sites = tidy(self.block.sites, |s| {
            let s = s.split_once("://").map_or(s.as_str(), |p| p.1);
            let s = s.split(['/', '?', '#', ':']).next().unwrap_or("");
            s.trim_start_matches("www.").to_string()
        });
        self
    }
}

fn unit(v: f32) -> f32 {
    if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 }
}

fn tidy(list: Vec<String>, f: impl Fn(String) -> String) -> Vec<String> {
    let mut out: Vec<String> = list
        .into_iter()
        .map(|s| f(s.trim().to_lowercase()))
        .filter(|s| !s.is_empty())
        .collect();
    out.sort();
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_or_partial_settings_load_with_defaults() {
        let s: Settings = serde_json::from_str(r#"{"lang":"en","unknown":1}"#).unwrap();
        assert_eq!(s.lang, "en");
        assert_eq!(s.fps, 30);
        assert!(s.ceremony && s.flight_sounds);
        for (old, new) in [
            ("low", "eco"),
            ("high", "cinematic"),
            ("auto", "auto"),
            ("?", "auto"),
        ] {
            let s = Settings {
                quality: old.into(),
                ..Settings::default()
            };
            assert_eq!(s.clean().quality, new);
        }
    }

    #[test]
    fn site_rules_are_reduced_to_a_domain() {
        let mut s = Settings::default();
        s.block.sites = vec![
            " https://www.YouTube.com/watch?v=1 ".into(),
            "youtube.com".into(),
            "".into(),
        ];
        s.volume = 9.0;
        let s = s.clean();
        assert_eq!(s.block.sites, ["youtube.com"]);
        assert_eq!(s.volume, 1.0);
    }
}
