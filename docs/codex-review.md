# Codex への監査依頼（読み取り専用）

次の 1 行で実行する。`read-only` のサンドボックスなので、ファイルは変更されない。

```powershell
Get-Content docs\codex-review.md -Raw | codex.cmd exec --sandbox read-only -
```

---

You are an independent reviewer. Read only: do not change, create or delete any file, and do not use the network.

The project is FocusFlight 2.0.0, a Tauri 2 desktop focus timer for Windows (Rust owns all state; React and three.js draw it). Start from CLAUDE.md, docs/design.md and `git diff v1.0.0 --stat`. New in this version: the torn boarding pass (src/tear.ts, src/Stub.tsx), flight legs (src-tauri/src/legs.rs, src/flight/path.ts), the 3D world (src/globe/), and opt-in satellite tiles (src-tauri/src/tiles.rs, src-tauri/src/net.rs, src/Earth.tsx, src/flight/tiles.ts, src/globe/clip.ts, src/globe/homes.ts).

Look for real defects, most serious first:

1. Anything that can lose or duplicate a flight record, or let the picture, the network or a skip change the focus time.
2. Double start from the boarding pass; a stub left held after focus is lost.
3. Deadlocks between the engine lock, the main thread and the tile threads. Unbounded threads, memory or queues.
4. Requests sent without the user's consent, personal data in requests, tiles stored against a service's rules, a cache that can pass its limit, unsafe parsing of downloaded bytes.
5. GPU resources, listeners or timers that are never released; drawing while the window is hidden.
6. Database upgrade from 1.0.0: old settings must load, and old records must stay.

For each finding give file:line, the concrete sequence that triggers it, what goes wrong, and the smallest fix. Mark anything you could not confirm from the code as unconfirmed. Do not report style. Finish with the areas you did not look at.
