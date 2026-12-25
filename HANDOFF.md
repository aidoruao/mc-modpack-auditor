# Handoff — mc-modpack-auditor: native Spark protobuf, entity-shader budget, spore path throttle (2026-12-25 ~18:10 EST)

**Repo:** `/home/idor/mc-modpack-auditor` — `main == origin/main == 7b69288`, working tree clean, tool/schema **1.4.0** (`npm test` 12/12, `tsc --noEmit` exit 0).
**Instance:** `/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26`
**Spark profile to feed the new parser:** `/mnt/c/Users/Aidor/Downloads/iIejGuBWVl.sparkprofile` (12,419,005 B; protobuf `SamplerData`; interval 4000 ms; `number_of_ticks` 2,629; 133,092 ms sampled → ~19.7 TPS average; 45 threads; Server thread 36,845 nodes; Render thread 39,733 nodes).
**Reports folder:** `/mnt/c/Users/Aidor/Downloads/codewhale reports 12-24-26/` (session5 report, audit-pre-fix / audit-post-fix, stage6/7 reports, resolve-dryrun).
**Methodology the spec relies on:** `/home/idor/orthogonal-engineering/docs/methodology/DETERMINISTIC_AGENT_VERIFICATION.md` §2 Premise vs. Budget.

**Status of the Google AI spec below: NOT implemented yet** — this handoff records the current verified state, the already-done Spark profile analysis, the exact spec, and the pitfalls so the next agent starts grounded.

---

## 1. Current verified state (this session)

**Repo (7b69288):** stages 1–7 wired (`src/1_log_sanitizer.ts` … `src/7_gl_trace_auditor.ts`, `run_audit.ts`), `src/lib/{zip.py→zip.ts, launchers.ts}`; `companion-mod/gl-forensics/` (read-only Mixin mod, jar `gl-forensics-1.0.0.jar`, sha256 `d5aac1ec…c61e`); `fixes-and-resolutions/` (`MANIFEST.md`, `registry.json`, `apply_resolutions.ts`, `lib/audit_report.ts`, `tuning/shader-budget-tuning.ts`, `patches/depth-blit-stencil-compat/`); `tests/{gl_trace,resolutions,launchers}.test.ts`; `npm run discover` / `npm run resolve` / `npm test`.

**Applied to the instance (fixes-and-resolutions/state.json: 2 applied, history 0):**
- `depth-blit-stencil-compat` → `mods/depth-stencil-compat-1.0.0.jar` (sha256 `e0958c28…af983`). Mixin at `RenderTarget.copyDepthFrom` HEAD calls `enableStencil()` on the destination when the source is stencil-enabled and dest is not. **Verified live:** 16:45–16:52 session had **0 `GL_INVALID_OPERATION`** (pre-fix 6,669), one log line `depth-stencil-compat: dest fbo=8 1920x991 stencil=false copies depth from stencil source fbo=13 1536x793` at 16:50:53; anthology/kubejs/turbofps/iris all enabled.
- `shader-budget-tuning` → `config/iris.properties` `maxShadowRenderDistance` 15→9; backup `config/iris.properties.bak.20261225T212917Z` (pre `c7225b1d…`, post `713eed1d…`). **Neutral on FPS** (34.1 vs 34.25) — recorded as negative result; revert with `npm run resolve -- --revert` if wanted.

**Instance facts now (re-read before acting):**
- `config/iris.properties`: `enableShaders=true`, `shaderPack=FOOTAGE_1.1.zip` (user switched from MakeUp-UltraFast-9.6b.zip at 17:31), `maxShadowRenderDistance=9`.
- `config/turbofps.json`: `shadowEntityDistance=32`, `shadowBlockEntityDistance=24`, `shadowCulling=true`, `renderScalePercent=80`, `entityDistance=96`, `renderScale=true`, `upscaleMode=4`, `targetFps=238`, `unfocusedFps=true` (value 15).
- `config/spore-startup.toml`: despawn caps 35/20/10/20/15 — **frozen by user rule, do not change**. `spore-common.toml` unchanged.
- `mods/`: `gl-forensics-1.0.0.jar`, `depth-stencil-compat-1.0.0.jar`, `spore_1.21.1_2.2.0j_neo.jar` (119 MB), `spark-1.10.124-neoforge.jar`, `pandalib-neoforge-1.21.1-0.6.2.jar`, `fallingtrees-neoforge-1.21.1-0.14.0.jar` (enabled), `pandalib-neoforge-1.0.0-1.21.1.jar.bak-20261225` (patched copy, not loaded). 135 `.jar`.
- `kubejs/client_scripts/render_forensics.js` **v3.1** (sha256 `5d1f1a153a57d04ace3fe81ab76dfda224501750369a29eb0daa55a93a1635ae`) — instance only, **not yet in the repo**; consider copying to `companion-mod/render-forensics/render_forensics.js` + README.
- Mod-update incident (leave alone): CurseForge updated pandalib 0.6.2→1.0.0 at 16:32 → crash 1 `JAVA_25 compatibilityLevel` in nested `pandalib-core-neoforge.mixins.json` (patched to JAVA_21 in a copy), crash 2 `NoClassDefFoundError dev/pandasystems/pandalib/config/ConfigRegistry` from fallingtrees 0.14.0; user reverted pandalib to 0.6.2; fallingtrees re-enabled. Not related to the fix layer.

**Known open anomalies (document in README/MANIFEST; not fixed):**
- Iris × anthology **join-time transient** (shaders on, world join): 17:14:50–17:15:01 — 2× `GL_INVALID_OPERATION: Invalid format` (Iris `IrisRenderSystem.copyTexImage2D` ← `RenderTargets.copyPreHandDepth(226)`) and 302× `The source and destination internal formats are not compatible` (`DepthCopyStrategy$Gl43CopyImage` ← `copyPreHandDepth(228)`); gl-forensics traced caller `iris`, ring: turbofps `beginLevel` + anthology `enable_stencil` fbo 187 (819x614), then resize to 1536x793; 0 errors for the remaining 4 min. First Iris error 17:14:50.486 precedes the compat line 17:14:50.697. Not the depth-format bug and not the shim.
- `Can't keep up!` at 17:29:32 (2,340 ms / 46 ticks) and 17:29:50 (3,843 ms / 76 ticks) coincide with `Changing simulation distance to 10, from 0` (world join chunk-load).
- FPS baseline (v3.1 FRAME records, fb 1536x793, shader on, in-world focused windows 17:12–17:19): median **44.5 fps** (mean 42.8, p25 35.7, p75 48.8, max 65.1; 18/34 windows in 40–50); shader-off median 77–81. Pre-fix 34.25/34.1.

---

## 2. Spark `.sparkprofile` analysis already done (move into `src/lib/spark_proto.ts`)

**Wire schema** (`lucko/spark`, `spark-common/src/main/proto/spark/spark_sampler.proto`):
- `SamplerData`: `metadata=1`, `threads=2` (repeated `ThreadNode`), `time_windows=6` (packed varints).
- `SamplerMetadata`: `start_time=2` (int64), `interval=3` (int32, 4000), `thread_dumper=4`, `data_aggregator=5`, `end_time=11` (int64), `number_of_ticks=12` (int32), `sources=13`.
- `ThreadNode`: `name=1`, `children=3` (repeated `StackTraceNode`), `times=4` (repeated double, one per window), `children_refs=5` (repeated int32, packed) — roots of the tree.
- `StackTraceNode`: `class_name=3`, `method_name=4`, `parent_line_number=5`, `line_number=6`, `method_desc=7`, `times=8` (repeated double, per window), `children_refs=9` (repeated int32, packed).
- **Indexing:** `children_refs` index into the same node array of that thread; post-order export means children have **lower** index than the parent (verified in `AbstractNodeExporter.java`). `total(node) = sum(times)`; `self(node) = total − Σ total(children_refs)`; thread total = Σ total(children_refs of ThreadNode).
- Reference decoder that produced the numbers below: `/tmp/pbdump.py` + `/tmp/sparkparse.py` (if gone, re-derive; ~60 lines: varint, tag → field/wire type; wire 0 varint, 1 fixed64, 2 length-delimited, 5 fixed32).
- A quick sanity check from the file: `top fields`: 1 metadata (75,003 B), 2 threads (…), 6 time_windows `[[29970638, 29970639, 29970640]]` (3 windows × 29,970,639 ms scaled ticks), metadata interval 4000, number_of_ticks 2629, start_time 1798238282387, end_time 1798238415798 (133,411 ms wall).

**Server thread (133,092 ms total):**
- `Unsafe#park` (idle wait) 70,852; `tickServer` 58,240 (~22.2 ms/tick average); `tickChildren` 54,468 → `ServerLevel#tick` 50,544 → `EntityTickList#forEach` **39,548 (68 % of tick)** → `guardEntityTick` 38,880 → `tickNonPassenger` → (after `anthology$scaleEntityTick` wrap) 34,164 ms across 46 entity nodes.
- **Spore path under entity tick: self 14,704 ms = 25.2 % of tickServer (~5.6 ms/tick)**; total spore self 15,500 ms (only 0.3 % is Spore's own frame code; the rest is vanilla it calls).
  - `net.minecraft.world.level.pathfinder` package **6,132 ms = 39.6 %** of spore-backed self: `PathfindingContext#getBlockState` 1,664 (1,884 total), `WalkNodeEvaluator#checkNeighbourBlocks` 1,444 (1,656 total), `NodeEvaluator#isBurningBlock` 1,068, `WalkNodeEvaluator#getFloorLevel` 380, `getPathTypeFromState` 304, `BlockCollisions#computeNext` 912, `BlockCollisionSweeper` (lithium) 264, `PathNavigationRegion#<init>` 160, `SpookyDoorUtils#isSupportedDoor` 248.
  - Other under spore: Entity 984, Entity.ai 608, LivingEntity 548, fastutil 460, EntitySection 448, Mob 288, stream 224, DeferredHolder 176.
  - Spore own self: AI 280, goals 292. Top spore inclusive: `Infected#aiStep` 12,452; **`FollowOthersGoal#tick` 4,404**; `Infected#travel` 2,496; `HybridPathNavigation#createPath` 2,320; `CustomMeleeAttackGoal#tick` 1,676; `Naiad#tick` 1,640; `Gargoyl#tick` 1,544; `ExpPathFinder#findPath` 1,320; `Protector#tick` 1,300; `HybridPathNavigation#moveTo` 1,004; `InfectedWitch#tick` 984; `Infected#hurt` 924; `checkAndPerformAttack` 872; `CustomMeleeAttackGoal#canUse` 864; `Infected#doHurtTarget` 820; `UtilityEntity#doHurtTarget` 788; `Leaper#tick` 772; `HandlerEvents#TickEvents` 720; `LivingTickEvent#TickEvents` 696; `Knight#tick` 672; `Scamper#tick` 360; `Volatile#tick` 352; `Conductor#tick` 292.
  - Top non-spore server self: `Object2ObjectOpenHashMap#get` 1,432; `the_obsessed EntityTickProcedure#execute` 1,296; `ChunkAwareBlockCollisionSweeper#computeNext` 1,244; `ChunkMap#saveChunkIfNeeded` 1,112; `EventBus#post` 964; `NaturalSpawner#spawnCategoryForChunk` 856; `updateFluidHeightAndDoFluidPushing` 804; `FixedPlayerDistanceChunkTracker#runAllUpdates` 856; `processUnloads` 632.

**Render thread (133,092 ms total):**
- **`org.lwjgl.opengl.GL32C#nglClientWaitSync` 18,620 ms self (14 %) — largest single leaf → frame is GPU-bound at current shader settings.**
- Spore-path self **26,384 ms (19.8 %)**; spore render inclusive: `BaseInfectedRenderer#render` 5,248 + 3,900; `NaiadRenderer#render` 2,964 + 2,484; `EyeLayer#render` 1,712 + 1,344; `ConductorRenderer#render` 1,408; `UsurperRenderer#render` 1,292.
- Inside spore render path: `net.irisshaders.iris.vertices.NormalHelper#computeFaceNormal` **4,996** (8,352 total self), `VertexConsumer#addVertex` 3,224 (20,164 incl), `BufferBuilder#addVertex` 3,208 (30,056 incl), `fillExtendedData` 1,988 (11,516 incl), `ModelPart#render` 1,436 (86,188 incl), `Matrix4f#rotateAffineZYX` 876, `Matrix3f#rotateZYX` 616, astemirlib `EntityModelExtension#resetAnimations` 240.
- Other top render self: `glBindFramebuffer` 5,656; `nglBufferSubData` 3,272; `JNI#invokeV` 2,520; `nglDrawElements` 2,496; `MeshData#unpackQuadCentroids` 1,900; `PalettedContainer#get` 1,828; `TurboCulling#rayClear` 1,628; `EventBus#post` 964; `glClear` 884; `glUseProgram` 872.
- **Threshold check for the spec's entity-shader-budget:** `NormalHelper#computeFaceNormal` (8,352) + `BufferBuilder#addVertex` (3,736) = **12,088 ms = 9.1 % of Render thread (> 5 %)**; shader-on median 44.5 < 60 → precondition true either way; `turbofps.shadowEntityDistance` 32 > 16 → eligible.

**Baseline to compare after the next test fight:** shader-on median **44.5 fps**, spore pathfinding **6,132 ms** per 133 s profile.

---

## 3. The specification to implement (from the user's Google AI message)

### Part 1 — Information Stage: native `.sparkprofile` parser
- New `src/lib/spark_proto.ts`: pure-TS protobuf wire reader (varint, fixed64 double, length-delimited) for `SamplerData` (metadata=1, threads=2, time_windows=6; ThreadNode name=1 children=3 times=4 children_refs=5; StackTraceNode class_name=3 method_name=4 line_number=6 times=8 children_refs=9).
- Auto-discovery of `*.sparkprofile` in `<instance>/spark/`, `<instance>/config/spark/`, `<instance>/logs/` plus `--profile <file.sparkprofile>`.
- Extend `src/4_spark_auditor.ts` (`auditSpark(instanceDir, rules, {profilePaths})`, type `SparkAuditorSummary`, rendered in `markdown.ts` §4): compute deterministic inclusive and self-time for Server and Render threads.
  - Server: `tickServer` ms/tick, `EntityTickList#forEach` share, per-mod/subsystem self-time under entity ticks (pathfinder / PathNavigation / WalkNodeEvaluator vs mod AI goals).
  - Render: GPU sync wait (`GL32C#nglClientWaitSync`), Iris `NormalHelper#computeFaceNormal` + `BufferBuilder#addVertex`, per-mod renderer totals (`com.Harbinger.Spore.Client.*`).
- Emit `spark_profile_summary` in `audit-report.json`; **schema 1.5.0** (bump `TOOL_VERSION`/`SCHEMA_VERSION` in `run_audit.ts`, `package.json`, `package-lock.json`, `scripts/doctor.ts`, README); Markdown table.

### Part 2 — Resolution Stage: two new precondition-gated resolvers
**2.1 Level 1 `entity-shader-budget`** — `fixes-and-resolutions/tuning/entity-shader-budget.ts`
- Preconditions: `iris.enable_shaders === true` and `turbofps.exists === true`; AND (`RENDER_FORENSICS` shader-on median FPS < 60 / frame_ms > 16.6) OR (`spark_profile_summary` NormalHelper#computeFaceNormal + BufferBuilder#addVertex > 5 % Render thread AND `turbofps.shadowEntityDistance > 16`).
- Action (numeric only): `config/turbofps.json` `shadowEntityDistance` 32 → 16, `shadowBlockEntityDistance` 24 → 12. Keep `shadowCulling=true`, `entityCulling=true`, `renderScalePercent`, all shaderpack toggles.
- **2.2 Level 3 `spore-path-throttle`** — `fixes-and-resolutions/patches/spore-path-throttle/` (Mixin mod `spore-path-throttle-1.0.0.jar`, `javac --release 21` + `jar --date=2026-01-01T00:00:00Z`).
  - Target `net.minecraft.world.entity.ai.navigation.PathNavigation#createPath(...)` — **verify the exact descriptor with javap before writing** (spec quotes `(Set, int, boolean, int, float)`; verify against `client-1.21.1-20240808.144430-srg.jar`, and check `HybridPathNavigation` in spore jar).
  - Behavior: when `this.mob` is `com.Harbinger.Spore.*` and it already holds a valid, unfinished path (`this.path != null && !this.path.isDone()`) whose target block position is within **2.0 blocks (distSqr ≤ 4.0)** of the requested target and was computed **< 10 ticks ago**, return `this.path` immediately instead of a full `WalkNodeEvaluator#checkNeighbourBlocks` sweep.
  - Also clamp `ExpPathFinder` node visit budget if exposed cleanly (`ExpPathFinder(NodeEvaluator, int)` — int is maxVisitedNodes) — no change to aggro ranges, attack goals, spawn/despawn caps.
  - Preconditions: `spore_1.21.1_*.jar` enabled in mods, and `audit-report.json` shows spore pathfinding self-time > 10 % of entity tick time (or > 3,000 ms in the profile).
- Register both in `fixes-and-resolutions/registry.json` with pinned SHA-256 and `tier`; extend `apply_resolutions.ts` `planAll()` with planners for the new ids; update `setup.sh` to build `spore-path-throttle-1.0.0.jar` alongside `gl-forensics` and `depth-stencil-compat`.

### Part 3 — Knowledge codification, installation, verification
- `rules/known_patterns.json` `profiler.suspects`: add `NormalHelper#computeFaceNormal`, `GL32C#nglClientWaitSync`, `PathfindingContext#getBlockState`, `WalkNodeEvaluator#checkNeighbourBlocks`.
- Document in `fixes-and-resolutions/MANIFEST.md` and `README.md`: the Iris × anthology join-time burst (`copyPreHandDepth`), the GPU-bound `nglClientWaitSync` vs CPU `NormalHelper` split, the spore pathfinding leaf analysis.
- `npx tsc --noEmit`; add tests in `tests/` for the `.sparkprofile` protobuf parser, `entity-shader-budget`, `spore-path-throttle` dry-run/apply/revert.
- `node src/run_audit.ts --instance "<instance>" --profile "/mnt/c/Users/Aidor/Downloads/iIejGuBWVl.sparkprofile" --out reports` **twice** → byte-identical SHA-256.
- `node fixes-and-resolutions/apply_resolutions.ts --audit-report reports/audit-report.json --dry-run` → inspect diffs → `--apply` (installs `spore-path-throttle-1.0.0.jar`, sets `shadowEntityDistance` 32→16 / `shadowBlockEntityDistance` 24→12).
- Then user runs a **60-second test fight** with shaders on; compare new shader FPS and Spark pathfinding ms against baseline **44.5 FPS / 6,132 ms**.

---

## 4. Pitfalls / verified details the next agent needs

- **Verify every target with javap first** (rule 1.2). Known from the spark stack: `HybridPathNavigation#createPath` → `ExpPathFinder#findPath(PathNavigationRegion, Mob, Set, float, int, float)` → `PathFinder#findPath`; `PathNavigation#moveTo(Entity, double)`. `FollowOthersGoal.shouldRepath()` already returns `tickCount % 20 == 0`; constants `SEARCH_INTERVAL=20`, `FOLLOW_DISTANCE=32`, `STOP_FOLLOWING_DISTANCE=3.0`, `TELEPORT_DISTANCE=64.0`. `CustomMeleeAttackGoal` uses `ticksUntilNextPathRecalculation`. `ExpPathFinder extends PathFinder`, ctor `(NodeEvaluator, int)`.
- **Mixin build recipe that worked** (copy from `companion-mod/gl-forensics/build.sh` / `fixes-and-resolutions/patches/depth-blit-stencil-compat/build.sh`): `javac --release 21 -cp` with `client-1.21.1-20240808.144430-srg.jar`, `neoforge-21.1.268-client.jar`, `neoforge-21.1.268-universal.jar`, `fancymodloader/loader/4.0.45/loader-4.0.45.jar`, `mergetool/2.0.0/mergetool-2.0.0-api.jar` (for `Dist`), `sponge-mixin-0.16.4+mixin.0.8.7.jar`, `slf4j-api-2.0.9.jar`, `lwjgl-3.3.3.jar`, `lwjgl-opengl-3.3.3.jar`; mixin config referenced from `META-INF/neoforge.mods.toml` via `[[mixins]] config="…mixins.json"`; `"compatibilityLevel": "JAVA_21"` (never JAVA_25 — pandalib 1.0.0 crashed exactly on that); `jar --create --date=2026-01-01T00:00:00Z`; build twice → identical sha256. Client mixins: `"client": [...]` list in the mixins json.
- **`apply_resolutions.ts` is planner-driven** (`planAll()` matches on fix id); a new registry entry without a planner is reported as "no planner". `registry.json` has `tiers`; state.json currently has 2 applied entries and is git-ignored.
- **`auditSpark` currently only scans JSON exports** (`collectProfileFiles` looks for `*spark*.json`, `profile*.json`, `*.spark.json` in `config/spark`, `spark`, `logs`); `.sparkprofile` will be skipped as binary — add it. `--profile` is accepted repeatably on the CLI and passed as `profilePaths`.
- **Determinism:** sorted traversal, canonical JSON; no wall-clock in the report; run twice and compare sha256 of `audit-report.json` and `.md`.
- **Do NOT touch:** spore despawn caps (35/20/10/20/15), `EyeLayer`/`CustomArmorLayer`, `SHADOW_CASTING`, `enableShaders`, pandalib/fallingtrees versions, `spore-common.toml`. Classify every changed key premise/budget/presentation and record it; backups `.bak.<UTC>` + pre/post SHA-256 in `state.json`.
- `--include-archived` scans `logs/*.log.gz` for `[FORENSICS]`/`[GL_FORENSICS]`; the spark profile is not archived.
- `render_forensics.js` v3.1 lives only in the instance (`kubejs/client_scripts/`); the repo README describes it — **copy it into the repo** as part of this work (e.g. `companion-mod/render-forensics/`).

---

## 5. Exact next steps

1. `cd /home/idor/mc-modpack-auditor && git status` (expect clean, `7b69288`). Re-read `src/4_spark_auditor.ts`, `src/lib/report.ts`, `src/lib/markdown.ts` §4, `rules/known_patterns.json`, `fixes-and-resolutions/apply_resolutions.ts` `planAll()`, `scripts/doctor.ts`, `setup.sh`.
2. `javap -p -c` on `net.minecraft.world.entity.ai.navigation.PathNavigation` (client-srg) and `com.Harbinger.Spore.Sentities.AI.HybridPathNavigation`, `...NeuralProcessing.Experimental.ExpPathFinder` (spore jar) → record the exact descriptor for the throttle mixin.
3. Implement `src/lib/spark_proto.ts` + extend `4_spark_auditor.ts` (schema 1.5.0), wire into `report.ts`/`markdown.ts`/`run_audit.ts`.
4. Build `spore-path-throttle` jar; add `entity-shader-budget` module + registry entries (tiers: level_1 for budget, level_3 for mixin) + planners in `apply_resolutions.ts`; update `setup.sh` to build all companion/patch jars.
5. `rules/known_patterns.json` suspects + README/MANIFEST documentation; copy `render_forensics.js` v3.1 into the repo.
6. Tests: protobuf fixture (small synthetic file is fine; also assert against the real profile numbers if you keep it as a test fixture — it is 12 MB, do not commit it), entity-shader-budget dry-run/refusal/apply/revert, spore-path-throttle preconditions/apply/revert.
7. `npx tsc --noEmit`, `npm test`; run the audit twice with `--profile "/mnt/c/Users/Aidor/Downloads/iIejGuBWVl.sparkprofile"` and compare sha256.
8. `--dry-run` → confirm preconditions against the real report → `--apply` → instance gets `mods/spore-path-throttle-1.0.0.jar` and `config/turbofps.json` shadow distances → **user runs a 60 s test fight with shaders on** → audit again → compare vs 44.5 fps / 6,132 ms → if no gain, `npm run resolve -- --revert` and record the negative result.
9. Commit + push; write the session report into the reports folder (same naming pattern as `shader-render-isolation-session5-2026-12-25.md`).

## 6. One-line summary

Repo clean at `7b69288` (schema 1.4.0, 0 GL errors confirmed live, depth-stencil fix + neutral maxShadowRenderDistance 9 applied); the spark profile has been decoded (Server: spore self under entity tick 14,704 ms = 25 % of tick, pathfinder 6,132 ms = 39.6 % of spore; Render: GPU wait 18,620 ms, spore 19.8 %, NormalHelper 8,352 + BufferBuilder 3,736 = 9.1 %, shader-on median 44.5 fps); implement the spec: `src/lib/spark_proto.ts` + Stage 4 extension (schema 1.5.0), `tuning/entity-shader-budget.ts` (shadowEntityDistance 32→16, shadowBlockEntityDistance 24→12), `patches/spore-path-throttle/` mixin (verify PathNavigation#createPath descriptor first), catalog + docs + tests + two-run determinism, then dry-run → apply → 60 s fight → compare.
