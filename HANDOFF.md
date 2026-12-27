# Handoff — mc-modpack-auditor: crash fix (`ExpPathFinderBudgetMixin` static), schema 1.5.0 (2026-12-26 ~16:55 EST)

**Repo:** `/home/idor/mc-modpack-auditor` — `main` at the 2026-12-26 crash-fix commit, tool/schema **1.5.0** (`npm test` 34/34, `tsc --noEmit` exit 0).
**Instance:** `/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26`
**Crash:** `crash-reports/crash-2026-12-26_16.49.17-server.txt` — caused by `sporepaththrottle.mixins.json:ExpPathFinderBudgetMixin` (fixed, jar rebuilt, re-applied — NOT yet confirmed by a launch).
**Reports folder:** `/mnt/c/Users/Aidor/Downloads/codewhale reports 12-24-26/` — session6 report (2026-12-25) and session7 crash-fix report `shader-render-isolation-session7-2026-12-26.md`.

---

## 1. 2026-12-26 crash — cause and fix

- **Cause.** `@ModifyVariable` handler `spt$clampVisitedNodes` in `ExpPathFinderBudgetMixin` was an instance method at `@At("HEAD")` of `ExpPathFinder(NodeEvaluator, int)`. Mixin (`Injector.checkTargetForNode`, sponge-mixin 0.16.4) requires any injector before the `super()` delegate call to be **static**: `InvalidInjectionException: @ModifyVariable handler before super() invocation must be static`. The class load failed when `ExpPathFinder` was first loaded — 16:16:59 (Gargoyl ctor), then 28 `Mixin apply for mod sporepaththrottle failed` lines, and the fatal `Ticking entity` crash at 16:49:16 on `spore:inf_human` (`InfectedHuman` evolving via `EvolvingInfected.Evolve` → `Busser` ctor).
- **What still worked.** `PathNavigationReuseMixin` applied correctly: 166 `spore-path-throttle: reusing path` lines (16:17:04–16:49, age 0–9 ticks). No `clamping ExpPathFinder` line ever appeared.
- **Fix.** `spt$clampVisitedNodes` is now `private static`. Jar rebuilt twice → sha256 `049a50217f7cf26b99c4bd4869091fd4b12995a7b153b3f0e81c65ff73947c7e` (was `61409a55…`); registry.json updated; re-applied with `--apply` (backup `mods/spore-path-throttle-1.0.0.jar.bak.20261226T215354Z`, pre `61409a55…`, post `049a5021…`); `state.json.applied` = 7 entries, history 0.
- **Guards added.** `tests/spore_mixin.test.ts` (3): registry sha == built jar sha, `@Mixin` handler targeting `<init>` at HEAD must be static (javap -v of the built jar), descriptor/mixin-target strings. `tests/mixin_inspector.test.ts` (2): Stage 2 `src/2_mixin_inspector.ts` now reports non-static `<init>` HEAD handlers as inspector errors (verified against the old broken jar → 1 error; fixed jar → 0 errors; synthetic javac-compiled jars when javac + sponge-mixin are available). `npm test` **34/34**, `tsc --noEmit` exit 0.
- **Post-fix audit** of the crashed session (`/tmp/audit-1226`, schema 1.5.0): mixin errors 0 (new jar), active collisions 0, 0 GL errors, iris maxShadowRenderDistance 6, turbofps 16/12, renderDistance 19 (user changed it), `log_sanitizer` root cause = CompletionException at line 5834 (the MixinTransformerError).

## 2. Repo state (schema 1.5.0)

- `src/lib/spark_proto.ts` — native `.sparkprofile` protobuf decoder + server/render metrics → `spark_auditor.spark_profile_summary` (session 6).
- `src/4_spark_auditor.ts` — discovers `*.sparkprofile` in `config/spark`, `spark`, `logs`, `--profile` (suffix or sniff), malformed → note.
- `src/2_mixin_inspector.ts` — **new**: flags non-static injector handlers targeting `<init>` at HEAD (`invalid handler: … Mixin throws InvalidInjectionException …`) under `errors`.
- `fixes-and-resolutions/tuning/entity-shader-budget.ts` — Level 1 (turbofps shadowEntityDistance 32→16, shadowBlockEntityDistance 24→12).
- `fixes-and-resolutions/patches/spore-path-throttle/` — Mixin jar `spore-path-throttle-1.0.0.jar`, sha256 `049a50217f7cf26b99c4bd4869091fd4b12995a7b153b3f0e81c65ff73947c7e`: PathNavigation.createPath reuse rule + ExpPathFinder `maxVisitedNodes` clamp ≤512 (static handler).
- `fixes-and-resolutions/registry.json` — 4 fixes; `apply_resolutions.ts` planners for all 4; `lib/audit_report.ts` reads spark summary + turbofps fields.
- `setup.sh` builds all three jars; `rules/known_patterns.json` suspects (+4); `companion-mod/render-forensics/` copy of `render_forensics.js` (v3.1, sha256 `5d1f1a15…35ae`).
- Tests: existing 12 + `spark_proto` 8 + `new_resolutions` 9 + `spore_mixin` 3 + `mixin_inspector` 2 = **34**.

## 3. Instance state now (2026-12-26 ~16:53 EST)

- `options.txt`: `renderDistance:19`, `simulationDistance:10` (renderDistance was 18 at 12-25 morning, 12 during the 12-25 session, 19 now).
- `config/iris.properties`: `enableShaders=true`, `shaderPack=FOOTAGE_1.1.zip`, `maxShadowRenderDistance=6` (backups `.bak.20261225T212917Z` pre-session-6, `.bak.20261225T231454Z` post-apply).
- `config/turbofps.json`: `shadowEntityDistance` 16, `shadowBlockEntityDistance` 12 (backup `.bak.20261225T231454Z`), `unfocusedFps=true` value 15, `renderScalePercent` 80, `shadowCulling=true`.
- `mods/`: `spore-path-throttle-1.0.0.jar` (049a5021…), backups `spore-path-throttle-1.0.0.jar.bak.20261226T001307Z` (61409a55…), `.bak.20261226T215354Z` (61409a55…); `depth-stencil-compat-1.0.0.jar` (e0958c28…), `gl-forensics-1.0.0.jar` (d5aac1ec…), `spore_1.21.1_2.2.0j_neo.jar`.
- `logs/latest.log` is from the crashed 16:10–16:49 session (game not restarted since the crash; current jar not loaded yet).

## 4. Verified vs not verified

- Verified: `tsc --noEmit` exit 0, `npm test` 34/34, audit on live instance exit 0 (mixin errors 0 with the fixed jar, 0 GL errors), inspector flagged the old broken jar (1 error) and not the fixed one, jar sha == registry, apply recorded (pre/post sha).
- **Not verified**: a game launch with the fixed jar (Mixin apply of the static handler at `ExpPathFinder` load, `spore-path-throttle: clamping ExpPathFinder maxVisitedNodes X -> 512` log line, no `Mixin apply for mod sporepaththrottle failed`); the 60 s focused test fight / FPS comparison; whether `maxVisitedNodes` clamp is acceptable behaviour (if Spore pathing suffers, remove the clamp or revert).
- Known open anomalies (documented, not fixed): unfocused fps 15-window pollution of the RENDER_FORENSICS summary; shaderpack switch (baseline 44.5 fps was MakeUp); `render_forensics.js` stale Limits comment; Iris × anthology join-time burst; `Can't keep up!` on join.

## 5. Next steps

1. Restart the game → confirm `logs/latest.log` has no `Mixin apply for mod sporepaththrottle failed`; look for `spore-path-throttle: reusing path …` and (on first Spore pathfinder creation with budget > 512) `spore-path-throttle: clamping ExpPathFinder maxVisitedNodes X -> 512`.
2. 60 s focused test fight, shaders on; then `node src/run_audit.ts --instance "<instance>" --out reports` (fresh `--profile` if captured); compare spore pathfinding self / share vs 5,284 ms / 13.36 % and fps vs 44.5 (note renderDistance 19 vs 12/18 and shaderpack FOOTAGE_1.1).
3. If behaviour regresses, `node fixes-and-resolutions/apply_resolutions.ts --revert` (LIFO, hash-verified) — note `--revert` also undoes the 12-25 config edits unless re-applied.
4. Open items: unfocused-window exclusion in the fps summary (not implemented); the `shader-budget-tuning` 9→6 change derived from renderDistance 12 — now 19, so `maxShadowRenderDistance` 6 may be too low relative to the new render distance (budget rule would propose ceil(19/2)=10 capped at current 6, i.e. no increase; consider whether to leave it).

## 6. One-line summary

The 2026-12-26 crash was our own `ExpPathFinderBudgetMixin` non-static `@ModifyVariable` handler at `<init>` HEAD; fixed to static, jar rebuilt (`049a5021…`) and re-applied, Stage 2 inspector now flags this rule, tests 34/34; next: restart the game and confirm no `Mixin apply for mod sporepaththrottle failed`.


## 8. 2026-12-27 — Stage 8 world legitimacy (schema 1.6.0)

- New `src/lib/nbt.ts` (gzip NBT reader) and `src/8_world_legitimacy_auditor.ts` (per-save level.dat/level.dat_old/playerdata/stats/advancements/GameRules + log signals: LAN, player commands, game-mode/time changes, command errors; world attribution via the most recent `ServerLevel[...]` line).
- Wired into `report.ts`, `run_audit.ts` (warning per tamper-indicator save), `markdown.ts` §8; schema/tool 1.6.0 (package.json, package-lock, doctor.ts, run_audit.ts).
- Tests `tests/world_legitimacy.test.ts` (5, synthetic NBT fixtures). `npm test` 39/39, `tsc --noEmit` exit 0.
- On the live instance: 11A clean; 4A tamper-indicator (LAN + player command, 2026-12-21); Creative Starter Kit unknown (creative, allowCommands=1); 1A–10A clean, with `naturalRegeneration=false` reported as a gamerule anomaly on the pre-11A worlds (11A is true).
- Methodology doc: `METHODOLOGY-LEGITIMACY.md` (how each signal is read, what would falsify a clean verdict, and what the tool cannot see).
