# Handoff — mc-modpack-auditor: native Spark protobuf, entity-shader budget, spore path throttle (2026-12-25 ~18:20 EST)

**Repo:** `/home/idor/mc-modpack-auditor` — `main` at the session-6 commit (working tree clean after the commit), tool/schema **1.5.0** (`npm test` 29/29, `tsc --noEmit` exit 0).
**Instance:** `/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26`
**Spark profile:** `/mnt/c/Users/Aidor/Downloads/iIejGuBWVl.sparkprofile` (12,419,005 B; sha256 `372e62df…bf9c`; protobuf `SamplerData`; interval 4000 ms; `number_of_ticks` 2,629; 45 threads).
**Reports folder:** `/mnt/c/Users/Aidor/Downloads/codewhale reports 12-24-26/` — session6 report `shader-render-isolation-session6-2026-12-25.md`.

---

## 1. What exists now (schema 1.5.0)

- `src/lib/spark_proto.ts` — native `.sparkprofile` decoder (protobuf wire: varint/fixed64/length-delimited; SamplerData metadata=1, threads=2, time_windows=6; ThreadNode name=1 children=3 times=4 children_refs=5; StackTraceNode class_name=3 method_name=4 parent_line_number=5 line_number=6 method_desc=7 times=8 children_refs=9). `total = sum(times)`; `self = total − Σ total(children_refs)`; thread total = Σ root refs; invalid refs counted. `summarizeSparkProfiles()` → per-file metadata + Server/Render thread top-20 self / top-15 inclusive + aggregated metrics (server: tickServer ms + ms/tick, EntityTickList#forEach share, spore subtree self, spore pathfinding self + shares, top-12 package groups under entity tick; render: nglClientWaitSync, NormalHelper#computeFaceNormal + BufferBuilder#addVertex, spore subtree share, top-10 spore Client renderers).
- `src/4_spark_auditor.ts` — discovers `*.sparkprofile` in `config/spark`, `spark`, `logs`; `--profile` accepts `.sparkprofile` or JSON (sniff); emits `spark_auditor.spark_profile_summary`; malformed profile → note. `markdown.ts` §4 renders it.
- `fixes-and-resolutions/tuning/entity-shader-budget.ts` — Level 1 resolver: trigger `(shader-on median fps < 60 || median ms > 16.6) || (spark entity-shader share > 5% && shadowEntityDistance > 16)`; proposals `shadowEntityDistance` 32→16, `shadowBlockEntityDistance` 24→12 (numeric-only, line-precise, simulated-JSON check).
- `fixes-and-resolutions/patches/spore-path-throttle/` — Mixin mod `spore-path-throttle-1.0.0.jar` (sha256 `61409a556be50c7f6ed96e6c94198d2625d7cae150fc1b8cd5006cba443eb755`): PathNavigation.createPath reuse (spore mobs, path not done, installed <10 nav ticks ago, target within 2.0 blocks → return current path) + ExpPathFinder maxVisitedNodes clamp ≤512 (`@ModifyVariable` on ctor int).
- `fixes-and-resolutions/registry.json` — 4 fixes (`depth-blit-stencil-compat`, `shader-budget-tuning`, `entity-shader-budget` (level 1), `spore-path-throttle` (level 3)); `apply_resolutions.ts` `planAll()` has planners for all 4; `lib/audit_report.ts` reads `spark_auditor.spark_profile_summary` + `shader_pipeline.turbofps.fields`.
- `setup.sh` builds gl-forensics, depth-stencil-compat, spore-path-throttle jars when `MC_LIBRARIES` exists (`--check` only reports).
- `rules/known_patterns.json` suspects += `render_compute_face_normal`, `gpu_client_wait_sync`, `pathfinding_get_block_state`, `pathfinding_check_neighbour_blocks`.
- `companion-mod/render-forensics/render_forensics.js` (v3.1 as installed, sha256 `5d1f1a15…35ae`, payload version 3) + README.
- Tests: `tests/spark_proto.test.ts` (8), `tests/new_resolutions.test.ts` (9) + existing 12 → 29/29.

## 2. Verified this session

- Two audits with `--profile iIejGuBWVl.sparkprofile`: `audit-report.json` sha256 `84c94244…56af`, `audit-report.md` sha256 `581d6286…1efd` — byte-identical.
- Profile numbers: Server 133,092 ms — tickServer 58,240 (22.15 ms/tick), EntityTickList#forEach 39,548 (67.91 %), spore subtree self 15,496 (26.61 %), spore pathfinding 5,284 (13.36 % of entity tick). Render 133,092 ms — nglClientWaitSync 18,620 (13.99 %), computeFaceNormal 8,352 + addVertex 3,736 = 12,088 (9.08 %), spore subtree 26,384 (19.82 %).
- Dry-run: 3 applicable (shader-budget 9→6, entity-shader-budget 32→16/24→12, spore-path-throttle), 1 refused (depth-blit-stencil-compat: 0 GL errors).
- `--apply` (23:14:54Z): iris.properties 9→6 (backup `iris.properties.bak.20261225T231454Z`, post `19c85566…`); turbofps.json 32→16 / 24→12 (backup `turbofps.json.bak.20261225T231454Z`, post `d20393a3…`); `mods/spore-path-throttle-1.0.0.jar` added (sha matches registry). state.json applied = 5 entries, history 0.
- Independent reviewer (second agent after the first hit a provider credit interruption): **VERDICT PASS**, no MAJOR+ findings; 2 MINOR + 3 NIT all fixed (rationale clause, skipped_reason for all-malformed profiles, HANDOFF pointer, dead `spt$reuseCount` field → jar rebuilt to sha256 `61409a556be50c7f6ed96e6c94198d2625d7cae150fc1b8cd5006cba443eb755`, spore-jar regex, optional chaining). See §5.
- After the rebuild the jar was re-applied to the instance: replaced (backup `mods/spore-path-throttle-1.0.0.jar.bak.20261226T001307Z`, pre `47bf6a7f…`, post `61409a55…`); the stale report correctly refused shader-budget-tuning (report 9 ≠ live 6) and entity-shader-budget (report 32 ≠ live 16); `state.json.applied` = 6 entries (history 0). `npm test` 29/29, `tsc --noEmit` exit 0.

## 3. Anomalies recorded (not fixed)

- **Unfocused fps**: 301/382 shader-on FRAME windows in current latest.log are exactly 15.0 fps = turbofps `unfocusedFpsValue` 15 (`unfocusedFps=true`). Shader-on median 15 is not focused play; the spark trigger (b) is the load-bearing precondition for entity-shader-budget. Keep the window focused for measurements.
- `options.txt` renderDistance changed 18→12 since session 5 → shader-budget rule proposed 9→6 (applied). Shaderpack switched to `FOOTAGE_1.1.zip` at 17:31:13 → the 44.5 fps baseline (MakeUp) is not a clean comparison.
- `render_forensics.js` "Limits" comment is stale (v2 STAGE semantics) — documented in companion-mod/render-forensics/README.md.
- Iris × anthology join-time burst (`copyPreHandDepth`, 2× invalid format + 302× incompatible) — documented; not fixed.
- `Can't keep up!` at 17:29:32 / 17:29:50 coincide with world-join simulation distance change — documented.

## 4. Not verified / next steps

1. Restart the game → new jar loads → check `logs/latest.log` for `spore-path-throttle: reusing path …` and `spore-path-throttle: clamping ExpPathFinder maxVisitedNodes … -> 512`. No lines after a fight = throttle never fired.
2. 60 s test fight, shaders on, window focused.
3. Re-audit: `node src/run_audit.ts --instance "<instance>" --out reports` (+ fresh `--profile` if captured).
4. Compare spark `spore_pathfinding_self_ms` / share vs 5,284 ms / 13.36 %; shader-on median fps vs 44.5 (same shaderpack caveat).
5. No gain → `node fixes-and-resolutions/apply_resolutions.ts --revert` (LIFO, hash-verified) and record the negative result.
6. Known open: unfocused-window exclusion in the RENDER_FORENSICS fps summary (not implemented); the `shader-budget-tuning` re-apply (9→6) if 9 was wanted.

## 5. Independent review (2026-12-25 ~19:15 EST)

- Reviewer agent (deepseek-v4-flash, `reviewer` role) over `git diff 6eaeb85..4acc13e` + doc edits: **VERDICT PASS**; claims verified in code: spark_proto field numbers, `self = total − Σ children`, sorted deterministic output, summary keys consumed by `audit_report.ts` / `entity-shader-budget.ts` / `planSporePathThrottle`, discovery dirs, JSON path preserved, malformed → note, `spark_profile_summary` attached + rendered, trigger/proposals/simulation-reparse, mixin descriptors/`@Shadow`/stamp/age window/distSqr, `@ModifyVariable(argsOnly, ordinal 0)` clamp ≤ 512, fail-open.
- Reviewer could not run tsc/npm test/javap/sha256sum itself (its read-only shell was denied; `/mnt/c` outside its workspace) — those rest on the parent's receipts: `tsc --noEmit` exit 0, `npm test` 29/29, `sha256sum mods/spore-path-throttle-1.0.0.jar` = `61409a55…b755` = registry.
- Findings fixed (commit `fix(review): ...`): rationale clause; skipped_reason for all-malformed profiles; dead `spt$reuseCount`; spore-jar regex (`spore.jar` accepted, own jar excluded); legacy-report optional chaining; HANDOFF pointer.
- Residual risks: mixin not run in-game; `@Shadow` on vanilla's `final mob` and `@ModifyVariable` ordinal resolve only at class-load; trigger (a) median includes unfocused 15 fps windows (documented).

## 6. One-line summary

Schema 1.5.0: native `.sparkprofile` parser + `spark_profile_summary`; Level 1 `entity-shader-budget` (32→16 / 24→12) and Level 3 `spore-path-throttle` (PathNavigation reuse + ExpPathFinder budget clamp) built, planned, applied live with `.bak` + SHA-256; two audits byte-identical; 28/28 tests; next is a focused 60 s fight after a game restart and a re-audit.
