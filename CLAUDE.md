# FocusFlight for Windows

Tauri 2 desktop app. Rust owns all state; the page only draws it. UI text is Japanese and English through `t(ja, en)`.

## Commands

- Test: `npm.cmd test`, `npm.cmd run typecheck`; in `src-tauri`: `cargo test`, `cargo clippy --all-targets`, `cargo fmt --check`.
- Release: `npm.cmd run tauri build -- --no-bundle`. The last link (LTO) takes minutes. Never add MSI or NSIS.
- Install or update this PC: `scripts\install.ps1`. Installed copy and user data are separate folders; see README.

## Rules that are easy to break

- **Time.** Only `src-tauri/src/session.rs` decides elapsed time and phases, from `win::awake_ms` (excludes sleep). The page extrapolates between events for display in `store.ts: clock`; never let it decide completion.
- **Recording is idempotent.** A flight's id is its primary key and it is written with `INSERT OR IGNORE`. Keep it so: completion can run again after a crash.
- **Locks.** `step()` holds the engine lock. Never wait for the main thread while holding it (use `run_on_main_thread`, as `refresh_tray` does), or startup deadlocks.
- **Nothing ticks.** The engine thread sleeps until the next phase boundary or 60 s checkpoint. No polling, no per-second events.
- **Closing mid-flight destroys the WebView** and Rust flies on. Page state that must survive belongs in Rust.
- **three.js stays out of the first bundle.** Only `src/globe/` imports it, lazily through `Globe.tsx`.
- **Focus protection** only minimises windows. No killing processes, no hosts, firewall or system changes.
- The app makes no network requests (WebView2 itself opens one connection, see docs/verification.md), and no bundled Apple fonts or FocusFlight assets.

## Checking the real app

- `FOCUSFLIGHT_DATA_DIR` points the app at a throwaway data folder. Always set it for tests; `node tools/seed.mjs` fills one.
- `tools/drive.mjs` launches the exe and drives its real window over the WebView2 debugging port (click by label, type, screenshot).
- `tools/measure.ps1` reports CPU, RAM and GPU including WebView2 children. Measure Release builds only.
- One instance per user: quit the installed app before driving a test build, or the test launch only raises the installed one.
- `node tools/build-assets.mjs <dir>` rebuilds the textures and airport list; it needs `sharp`, which is not a project dependency.
