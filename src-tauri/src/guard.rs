//! Focus protection. Watches which window comes to the front and minimises the
//! ones the user asked to keep away. Never ends a process, never changes the
//! system.

use crate::settings::Block;

#[cfg_attr(windows, path = "guard_win.rs")]
#[cfg_attr(target_os = "macos", path = "guard_mac.rs")]
mod os;
pub use os::{Guard, running};

pub fn app_blocked(rules: &Block, exe: &str) -> bool {
    let listed = rules.apps.iter().any(|a| a == exe);
    if os::SHELL.contains(&exe) {
        false
    } else if rules.allow_only {
        !listed
    } else {
        listed
    }
}

/// The rule that matches an address-bar text, if any.
#[cfg_attr(target_os = "macos", allow(dead_code))] // sites are not watched there
pub fn site_blocked<'a>(rules: &'a Block, address: &str) -> Option<&'a str> {
    let rest = address.trim();
    let rest = rest.split_once("://").map_or(rest, |p| p.1);
    let host = rest.split(['/', '?', '#', ':']).next()?.to_lowercase();
    rules
        .sites
        .iter()
        .find(|s| host == **s || host.strip_suffix(s.as_str()).is_some_and(|h| h.ends_with('.')))
        .map(String::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(allow_only: bool) -> Block {
        Block {
            enabled: true,
            allow_only,
            apps: vec!["discord.exe".into()],
            sites: vec!["youtube.com".into(), "x.com".into()],
        }
    }

    #[test]
    fn lists_work_both_ways_and_the_system_stays_usable() {
        assert!(app_blocked(&rules(false), "discord.exe"));
        assert!(!app_blocked(&rules(false), "code.exe"));
        assert!(!app_blocked(&rules(true), "discord.exe"));
        assert!(app_blocked(&rules(true), "code.exe"));
        for exe in os::SHELL {
            assert!(!app_blocked(&rules(true), exe));
        }
    }

    #[test]
    fn sites_match_the_domain_and_not_lookalikes() {
        let r = rules(false);
        for hit in [
            "youtube.com",
            "https://www.youtube.com/watch?v=1",
            "m.youtube.com/a",
            "HTTPS://X.COM:443/home",
        ] {
            assert!(site_blocked(&r, hit).is_some(), "{hit}");
        }
        for miss in [
            "netflix.com",
            "notyoutube.com",
            "youtube.com.example.org",
            "https://a.org/?u=youtube.com",
            "how to use x.com",
            "",
        ] {
            assert!(site_blocked(&r, miss).is_none(), "{miss}");
        }
    }
}
