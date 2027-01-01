use serde::{Deserialize, Serialize};

/// Every field has a default, so settings from older versions still load.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String,
    pub lang: String,
    pub home: String,
    pub focus_min: u32,
    pub round_min: u32,
    pub break_min: u32,
    pub show_elapsed: bool,
    pub volume: f32,
    pub muted: bool,
    pub effects: bool,
    /// Cabin, engine, rain, white, brown.
    pub mix: [f32; 5],
    pub notify: bool,
    pub quality: String,
    pub fps: u32,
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
            focus_min: 25,
            round_min: 25,
            break_min: 5,
            show_elapsed: false,
            volume: 0.5,
            muted: false,
            effects: true,
            mix: [0.7, 0.3, 0.0, 0.0, 0.0],
            notify: true,
            quality: "auto".into(),
            fps: 30,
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
        self.focus_min = self.focus_min.clamp(1, 720);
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
