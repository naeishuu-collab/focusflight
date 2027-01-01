# FocusFlight for Windows

Tauri 2 desktop app. Rust owns all state; the page only draws it. UI text is Japanese and English through `t(ja, en)`.

## Commands

- Test: `npm.cmd test`, `npm.cmd run typecheck`; in `src-tauri`: `cargo test`, `cargo clippy --all-targets`, `cargo fmt --check`.
- Release: `npm.cmd run tauri build -- --no-bundle`. The last link (LTO) takes minutes. No installer comes from this build.
- Installer for other people's computers: `node tools/make-installer.mjs` (NSIS, per user, under 20 MB; settings in `src-tauri/tauri.installer.json`). It takes this computer's paths out of the exe and adds the licence notices. Never hand out the everyday exe, and never run the installer on this PC under the real name: it would put a second copy beside the one from `install.ps1`.
- Mac: push to a branch `mac/…` and GitHub builds, tests and starts it (`.github/workflows/mac.yml`); dmgs, logs and a screenshot come back on `mac-out-aarch64` and `mac-out-x86_64`. For the page alone push to `look/…`: pictures from WKWebView come back on `look-out` in three minutes (trust `-snapshot.png`; WebGL is black in the other two there). Platform code is in pairs with the same functions: `win.rs`/`mac.rs`, `net_win.rs`/`net_mac.rs`, `guard_win.rs`/`guard_mac.rs`. The page asks `mac` in `src/format.ts`.
- Install or update this PC: `scripts\install.ps1`; it keeps the previous exe, and `-Rollback` returns to it. Installed copy and user data are separate folders; see README.

## Rules that are easy to break

- **Time.** Only `src-tauri/src/session.rs` decides elapsed time and phases, from `win::awake_ms` (excludes sleep). The page extrapolates between events for display in `store.ts: clock`; never let it decide completion.
- **Recording is idempotent.** A flight's id is its primary key and it is written with `INSERT OR IGNORE`. Keep it so: completion can run again after a crash.
- **Locks.** `step()` holds the engine lock. Never wait for the main thread while holding it (use `run_on_main_thread`, as `refresh_tray` does), or startup deadlocks.
- **Nothing ticks.** The engine thread sleeps until the next phase boundary or 60 s checkpoint. No polling, no per-second events.
- **One flight state.** Instruments, globe and pictures all read `way.state(ms)` from `src/flight/`. Aircraft speed is `speed`; the map goes by at `speed × rate`. Never show or animate one from another source.
- **Closing mid-flight destroys the WebView** and Rust flies on. Page state that must survive belongs in Rust.
- **three.js stays out of the first bundle.** Only `src/globe/` imports it, lazily through `Globe.tsx`.
- **Focus protection** only minimises windows. No killing processes, no hosts, firewall or system changes.
- **Network only by consent.** The one thing the app fetches is map tiles, in `tiles.rs` through `net.rs`, and only while the setting `earth` is `online` (default `offline`). The page never sees a URL. Before adding a source, read its terms and record them in docs/geodata.md; `Tile::kept` and `Tile::ahead` say what may be stored and preloaded. A tile that does not come must never touch the flight. (WebView2 itself opens one connection, see docs/verification.md.)
- **The pass is printed once.** `src/ticket.ts` draws the sheet (in millimetres) for the gate, the stub, the collection and the PNG; `src/paper.ts` only bends it. Torn ties stay torn. The printer's rhythm (`FEED`) is in both `Pass.tsx` and `audio.rs`.
- **The show never moves the clock.** `legs.rs` splits the focus time into taxi, take-off and so on; skipping changes only what is drawn and heard.
- **GPU memory is the scarce thing.** Photos are BC1 and heights R16 in texture arrays; everything in `src/globe/` has a `dispose`, and the world is dropped 20 s after the window is hidden.
- No bundled Apple fonts or FocusFlight assets. Generated airports are never presented as exact copies.

## Checking the real app

- `FOCUSFLIGHT_DATA_DIR` points the app at a throwaway data folder. Always set it for tests; `node tools/seed.mjs` fills one.
- `tools/check-app.mjs <exe> <out> <part>` runs whole checks (tear, drags, per-quality cost, minimise and tray, lost line) in a window off screen, on its own data. Build that exe with `--config` and another `identifier` so it can run beside the installed app. It stops if the window is in sight; the user may be working.
- `node tools/check-direction.mjs` proves which way the ground runs in both windows on nine routes (about a minute; needs `npm.cmd run dev`). Run it after touching anything in `src/flight/` or the camera. Ctrl+Shift+D in flight shows the same numbers.
- `node tools/check-tear.mjs` tears the pass with a mouse at 100, 150 and 225%.
- `tools/drive.mjs` launches the exe and drives its real window over the WebView2 debugging port (click by label, type, screenshot).
- `tools/measure.ps1` reports CPU, RAM and GPU including WebView2 children. Measure Release builds only.
- One instance per user: quit the installed app before driving a test build, or the test launch only raises the installed one.
- `tools/blender/` holds the scripts that make the models and the cabin (`cabin.py --depth` after changing its shape). Blender is needed only to rebuild them.
- `node tools/build-assets.mjs <dir>` rebuilds the textures and airport list; it needs `sharp`, which is not a project dependency.
