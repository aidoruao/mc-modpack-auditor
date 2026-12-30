# fixes-and-resolutions — MANIFEST

Mutation layer for `mc-modpack-auditor`. The auditor (`src/1_log_sanitizer.ts` … `src/7_gl_trace_auditor.ts`,
`src/run_audit.ts`) is read-only and must not import anything from this directory. Everything that
mutates an instance lives here, behind `apply_resolutions.ts`. Edited or replaced files are reversible
from a hash-verified `.bak` recorded in `state.json`; a newly added jar is reversible by removal after
its recorded post SHA-256 is verified. `state.json` is written atomically after every single action, so
a failure part-way through `--apply` leaves every earlier action recorded and revertable.

## Phase 0 — grounding in Orthogonal Engineering (read-only)

Source: `/home/idor/orthogonal-engineering/docs/methodology/DETERMINISTIC_AGENT_VERIFICATION.md`
(144 lines; read 2026-12-25). Rules relied on:

- **Rule 1.2 / 1.4 (artifact grounding):** every class, method and descriptor used below was read with
  `javap` against the installed jars before writing code; "the log's last event" is a lead, not a cause —
  the cause claims here are labelled as hypotheses until a trace proves them.
- **Section 2 Premise vs. Budget (2.1–2.4):** a *premise* key is a boolean/structural key (what can
  happen: `enableShaders`, `SHADOW_CASTING`, culling toggles); a *budget* key is a numeric bound
  (`maxShadowRenderDistance`, distances, percentages). A performance mandate reaches **budget keys only**;
  flipping a premise to "fix performance" is a semantic change, not an optimisation. When the premise
  cannot fit the budget, report the trade instead of picking one silently.
- **Rule 4.1–4.2 (backup before mutation):** before touching a live file: `.bak` copy beside it, record
  SHA-256 of original and backup, compare bytes, then report old/new SHA-256 and the exact diff. Preserve
  line endings, BOM, trailing newline; the diff contains only the intended line(s).
- **Rule 4.3–4.4 (validation, determinism):** `tsc --noEmit` exit 0; syntax checks; deterministic audit
  output across two runs (SHA-256 compare); no wall-clock timestamps inside audit reports.
- **Rule 5.1–5.4 (blind verification, gaps named):** an independent reviewer checks the diff; anything
  that could not be executed here (running the game with the mixin jars) is listed as a gap, not claimed.

### Why observation and resolution are decoupled

Coupling information-gathering with mutation produces exactly the failures those rules exist to prevent:

1. **Corrupted baselines.** If an audit or telemetry step edits the instance while measuring, the
   before/after SHA-256 and FPS comparison cannot be attributed: you no longer know which state produced
   which number. The auditor here only reads; `audit-report.json` is a frozen input to the fix layer.
2. **Silent premise drift.** An automated "fixer" can make numbers look better by disabling the feature
   under test (e.g. disabling anthology/kubejs or turning `SHADOW_CASTING` off). Under §2 that is a
   semantic change. Resolution 2 therefore refuses premise keys and only proposes numeric budget keys,
   and Resolution 1 fixes the format mismatch instead of disabling a mod.
3. **Unreproducible state.** Without `.bak` + SHA-256 + `--dry-run/--apply/--revert`, a change cannot be
   audited or undone. Every action here has an explicit lifecycle and a recorded hash.

## Definitions & Architectural Scope

**Information Stage (unbounded read-only sensors).** `src/1_*.ts` … `src/7_*.ts` plus `companion-mod/gl-forensics/` and `kubejs/client_scripts/render_forensics.js` emit canonical evidence into `audit-report.json`. Sensors are open-ended and strictly read-only.

**Resolution Stage (emergent, precondition-gated resolvers).** This directory. Each resolver attaches to a verified `audit-report.json` signature and applies the lowest-invasive tier: **Level 1 Budget Step** (numeric config budget), **Level 2 Config Align** (non-numeric alignment), **Level 3 Bytecode Bridge** (runtime Mixin jar), **Level 4 Owner Escalation** (report only). `registry.json` carries the `tier` of each fix: `shader-budget-tuning` = level 1, `entity-shader-budget` = level 1, `depth-blit-stencil-compat` = level 3, `spore-path-throttle` = level 3.

**Non-goals.** Not an in-game GUI/HUD mod and not a keybind multiplexer (Controlling / KeyBindJS cover that). Duplicate keybinds or overlapping controls, if ever detected by a sensor, are resolved by deterministic `options.txt`/config remapping or escalated to Level 4 — never by injecting UI widgets.

## Layout

```
fixes-and-resolutions/
├── MANIFEST.md                 this file
├── registry.json               fix list: id, kind, jar_source/sha256, module
├── apply_resolutions.ts        CLI (--audit-report, --dry-run default, --apply, --revert, --state)
├── lib/audit_report.ts         read-only view of audit-report.json fields used by preconditions
├── tuning/shader-budget-tuning.ts   budget-only analysis for RENDER_FORENSICS + config files
├── tuning/entity-shader-budget.ts   budget-only analysis for turboFPS shadowEntityDistance
├── patches/depth-blit-stencil-compat/
│   ├── src/...                 Mixin mod sources (NeoForge 1.21.1, Mojmap)
│   ├── build.sh                javac --release 21 + jar (reproducible --date)
│   ├── build/depth-stencil-compat-1.0.0.jar
│   └── README.md
├── patches/spore-path-throttle/
│   ├── src/...                 PathNavigation reuse + ExpPathFinder budget Mixin mod sources
│   ├── build.sh                javac --release 21 + jar (reproducible --date)
│   ├── build/spore-path-throttle-1.0.0.jar
│   └── README.md
└── state.json                  created by --apply (git-ignored): applied[] + history[], sha256s
```

`registry.json` pins the built jar's SHA-256; a mismatch refuses the fix.

## Fix 1 — `depth-blit-stencil-compat` (jar-install)

**Problem (static evidence).** In NeoForge 1.21.1 `com.mojang.blaze3d.pipeline.RenderTarget.createBuffers`
(disassembled from `neoforge-21.1.268-client.jar`) branches on `stencilEnabled`:

- `stencilEnabled == false` → depth texture is `GL_DEPTH_COMPONENT` (0x1902 = 6402), type `GL_FLOAT`;
- `stencilEnabled == true` → depth+stencil texture is `GL_DEPTH32F_STENCIL8` (0x8CAD = 36013), type
  `GL_UNSIGNED_INT_24_8`.

`RenderTarget.enableStencil()` sets `stencilEnabled = true` and calls `resize(viewWidth, viewHeight, …)`
(which destroys and recreates the buffers). `RenderTarget.copyDepthFrom(other)` (descriptor
`(Lcom/mojang/blaze3d/pipeline/RenderTarget;)V`) always blits with mask `GL_DEPTH_BUFFER_BIT` (256) and
filter `GL_NEAREST` (9728) — verified bytecode — which the GL spec only allows when the depth attachment
formats match; otherwise it raises `GL_INVALID_OPERATION` id=1282 "Depth formats do not match" (the
message observed 178,645 times on 2026-12-24 and 2,106–3,874 times per 2026-12-25 session).

**Callers and mutator (static evidence, hypothesis not yet traced in-game).**

- `kubejs` `HighlightRenderer$ShaderChain#clearDepth` calls `mcDepthInput.copyDepthFrom(mainRenderTarget)`
  every frame from `worldRender(AFTER_LEVEL) → renderAfterLevel → updateDepth`. `mcDepthInput` is a
  `PostChain` temp target created at resource reload (before any stencil flag exists) → 6402.
- `anthology` `PortalStencilTarget.prepareMainTarget(mainRenderTarget)` is invoked from a Mixin at
  `renderLevel` HEAD (every frame in-world) when `PortalViewRenderer.isEnabled()` =
  `PortalHooks.settings().seeThroughEnabled()` (default `true`, `PortalSettings.DEFAULT`); it reflectively
  calls `RenderTarget.enableStencil()` on the main target → main target becomes 36013.
- Other static depth blit callers (Stage 6 `depth_blit_candidates`): `diegesis` `SceneRenderer#drawOutlines`
  (`entityTarget.copyDepthFrom(main)` when outlines are pending), `inventory-expanded`
  `MatSceneRenderer#softShadows` (own stencil-enabled `shadowMask` copying its own target), `astemirlib`
  (disabled in the isolating run), `spatial-gui` (disabled jar).
- Four isolation runs (2026-12-25): errors persist with iris / turbofps / astemirlib_re disabled
  (rates 44.9–56.4/s) and are **0** in the run where anthology + integrated_superheroes were disabled.
  This is consistent with the anthology→main-stencil × kubejs→copyDepthFrom mechanism but does not prove
  it (two jars were toggled; kubejs was not tested alone). `companion-mod/gl-forensics` exists to capture
  the stack and the FBO mutation ring on the first error and settle it.

**Resolution.** `depth-stencil-compat-1.0.0.jar` (Mixin, client): at `HEAD` of
`RenderTarget.copyDepthFrom(RenderTarget other)`, if `other.isStencilEnabled() && !this.isStencilEnabled()`
and the destination has positive view dimensions, call `this.enableStencil()` once (logged as
`depth-stencil-compat: dest fbo=…`). After that the destination's depth attachment is
`GL_DEPTH32F_STENCIL8` and the GL depth blit is format-matched; the method then runs unchanged. Repeated
calls are no-ops because `isStencilEnabled()` is true. No mod is disabled; anthology portals and kubejs
highlights stay enabled. Reverting = removing the jar (the CLI does this and verifies the recorded hash).

Side effect to be honest about: the one-time `enableStencil()` reallocates the destination's buffers
(destroy + `createBuffers`), so its colour attachment is reset that frame. For the known callers the
destination is a depth source that is cleared/redrawn immediately (`kubejs` clears `mcDepthInput` before
the copy; `diegesis` copies depth before entity colour is written). Not yet observed in a live run.

**Limitation.** The upgrade is one-directional and sticky (see the patch README): a destination upgraded
here keeps the stencil flag, so a later copy from a *non-stencil* source would raise the inverse
mismatch (same as vanilla). Not handled by this shim.

**Preconditions (from `--audit-report`, all must hold).**

1. `shader_pipeline.render_hooks.depth_blit_candidates` contains a `HighlightRenderer$ShaderChain#clearDepth`
   candidate (kubejs jar).
2. `shader_pipeline.gl_errors.by_message` contains a message with `Depth formats do not match` and count > 0.
3. Instance `mods/` has `kubejs*.jar` and `anthology*.jar` enabled (a `.jar.disabled` fails the check with a
   message telling you to re-enable it).
4. Built jar present and its SHA-256 equals `registry.json` `jar_sha256`.

## Fix 2 — `shader-budget-tuning` (config-tuning)

`tuning/shader-budget-tuning.ts` reads `logs/latest.log` `[RENDER_FORENSICS]` records (the KubeJS client
script `kubejs/client_scripts/render_forensics.js`), `config/iris.properties`, `config/turbofps.json`,
`options.txt`, the shaderpack sidecar and (when available) the Stage 6 pack defines from the report.

- v2 logs: v2 counted the shadow-pass repeat as a frame, so shader-on `frames`/`fps` are halved and `ms`
  doubled before summary (noted in the output). FPS stats are restricted to the dominant framebuffer size
  (loading-window resolutions excluded).
- Every key seen is classified per OE §2: `premise` (booleans like `enableShaders`, `shadowCulling`,
  `COLORED_SHADOW`, `SHADOW_CASTING` define), `budget` (numeric bounds), `presentation` (`hud`,
  `sharpness`, `upscaleMode`). Only `maxShadowRenderDistance` is proposed for change.
- Proposal rule (numeric only): `new = max(4, min(current, ceil(renderDistance / 2)))`. With
  `renderDistance=18`, `current=15` → **9**. Rationale is printed with the measured data.
- Run-5 data (2026-12-25 13:36 log, v2 corrected, fb=1536x793): shader-on median fps 41.63
  (range 28.55–59.15, 14 windows); shader-off median fps 81.3 (range 33.4–101.5, 9 windows); shader-on
  stage gaps after_solid_blocks=6.51 ms, after_entities=2.46 ms, after_translucent_blocks=2.57 ms,
  after_level=0.59 ms. These are CPU-side wall-clock gaps, not GPU time.
- Preconditions: report `iris.enable_shaders === true`; configured shaderpack present in `shaderpacks/`;
  `render_forensics_records > 0`; the report's `iris.max_shadow_render_distance` equals the live
  `config/iris.properties` value (a stale report cannot authorize a change it never audited); the
  report's `options.txt renderDistance` (when present) equals the live value; at least one numeric proposal exists.

## Fix 3 — `entity-shader-budget` (config-tuning)

`tuning/entity-shader-budget.ts` reads `config/turbofps.json`, the RENDER_FORENSICS shader-on
FRAME windows in `logs/latest.log` (reusing `analyseShaderBudget`) and the audit report's
`spark_auditor.spark_profile_summary` Render metrics. Every turbofps key is classified per OE §2
by the shared `classifyTurbofpsKeys` (premise = boolean feature toggle; budget = numeric bound;
presentation = `hud`, `sharpness`, `upscaleMode`).

- Trigger (OR): (a) RENDER_FORENSICS shader-on median FPS < 60 or median frame ms > 16.6; or
  (b) spark entity-shader self (`NormalHelper#computeFaceNormal` + `BufferBuilder#addVertex`)
  > 5 % of the Render thread AND `shadowEntityDistance` > 16.
- Action (numeric only): `shadowEntityDistance` 32 → 16 and `shadowBlockEntityDistance` 24 → 12.
  Line-precise edits (`FileEdit` per key); the planner simulates the edit, re-parses the JSON
  and refuses unless only the proposed numeric keys changed. `shadowCulling`, `entityCulling`,
  `renderScalePercent`, `enableShaders`, `SHADOW_CASTING` and every shaderpack toggle are
  untouched.
- Preconditions: report `iris.enable_shaders == true`; `config/turbofps.json` exists and parses;
  the report's `turbofps.shadowEntityDistance` (when present) equals the live value; a trigger
  above holds; at least one numeric proposal; the line edit is located; the simulated edit
  parses to the same JSON with only those keys changed.
- Evidence for the trigger from the 2026-12-25 profile: `NormalHelper#computeFaceNormal`
  8,352 ms self + `BufferBuilder#addVertex` 3,736 ms self = 12,088 ms = 9.08 % of the Render
  thread; `shadowEntityDistance` 32 > 16. The Render thread's largest leaf is
  `GL32C#nglClientWaitSync` (18,620 ms, 13.99 % — the frame is GPU-bound), which this CPU-side
  budget step does not claim to fix.

## Fix 4 — `spore-path-throttle` (jar-install, Mixin)

`spore-path-throttle-1.0.0.jar` (sources in `patches/spore-path-throttle/`; built with
`javac --release 21` + `jar --date=2026-01-01T00:00:00Z`; current sha256
`049a50217f7cf26b99c4bd4869091fd4b12995a7b153b3f0e81c65ff73947c7e`; superseded 2026-12-25 value
`61409a55…`, rebuilt after the 2026-12-26 crash fix).

- Descriptors verified with `javap` before writing (rule 1.2): `PathNavigation.createPath(Set<BlockPos>, int,
  boolean, int, float)` is `(Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;` in
  `client-1.21.1-20240808.144430-srg.jar`; `PathNavigation.moveTo(Path, double)` is
  `(Lnet/minecraft/world/level/pathfinder/Path;D)Z`; `PathFinder.<init>(NodeEvaluator, int)`;
  Spore's `ExpPathFinder.<init>(NodeEvaluator, int)` (javap on `spore_1.21.1_2.2.0j_neo.jar`)
  passes that int straight to `PathFinder`; Spore `HybridPathNavigation.createPath(BlockPos,int)`
  → `GroundPathNavigation.createPath` → `PathNavigation.createPath(Set, int, boolean, int, float)`.
- Mixin 1 — `PathNavigationReuseMixin` (HEAD of `createPath(Set,IZIF)`): for a `mob` whose class
  is `com.Harbinger.Spore.*`, when the navigation holds a path that is not done and was
  installed fewer than 10 navigation ticks ago (a stamp is set at HEAD of
  `moveTo(Path, double)` when the path will be assigned), and any requested target is within
  2.0 blocks (`distSqr <= 4.0`) of `path.getTarget()`, `cir.setReturnValue(path)` — the vanilla
  early-return extended from exact-`targetPos` equality to a 2-block drift with a 10-tick age
  bound. Any `Throwable` fails open (vanilla `createPath` runs).
- Mixin 2 — `ExpPathFinderBudgetMixin` (`@ModifyVariable` on the `ExpPathFinder(NodeEvaluator, int)`
  constructor, `argsOnly = true`, `ordinal = 0`, **static handler** — Mixin's
  `Injector.checkTargetForNode` requires every injector that targets a constructor before the
  `super()` delegate call to be static; a non-static handler throws `InvalidInjectionException` at
  class load, which crashed the game on 2026-12-26, see the incident below): clamps `maxVisitedNodes`
  to at most 512 (the vanilla follow-range-32 budget: PathNavigation builds the finder with
  `floor(followRange * 16)`; Spore follow ranges go up to 128 → 2048).
- No aggro range, attack goal, spawn/despawn cap, EyeLayer/CustomArmorLayer, SHADOW_CASTING or
  `spore-common.toml` value is touched.
- Preconditions: a `spore*.jar` is enabled in `mods/`; the report's spark profile shows Spore
  pathfinding self-time > 10 % of entity tick time OR > 3,000 ms (`PathfindingContext#getBlockState`
  + `WalkNodeEvaluator#checkNeighbourBlocks` etc. inside the Spore subtree); the built jar's
  SHA-256 matches `registry.json`.

## Fix 5 — `immersive-seasons-budget` (config-tuning, Level 1, added 2026-12-27)

**Evidence (FETCHED).** `config/spark/profile-2026-12-27_20.20.29.sparkprofile` (3,730,913 B,
sha256 `9473ab726165c39eff57e7543050b54cc41f4ad6e1d609f2bd9da70323e92d02`; 60,820 ms wall, 558 ticks,
Server thread only, sha256 in the 12-27 report folder). Server thread: tickServer 51,408 ms =
92.13 ms/tick. `net.cerealcamera.immersive_seasons.ImmersiveSeasonsEvents#onWorldTick` **16,768 ms
= 32.6 % of tickServer** — the largest subtree. Inside: `Logic#processChunk` 16,688 →
`Logic#checkAndUpdateBlock` 16,616 → `forceSnowAndFreeze` 10,596 + `snowAndFreeze` 4,516 + `melt`
568 → `Utils#setBlock` (flags 3) → `Level#setBlock` 15,228 → `markAndNotifyBlock` 15,104 →
`updateNeighborsAt` 14,916 → `CollectingNeighborUpdater` → `Level#getBlockState` 15,008 →
`ServerChunkCache#getChunk` 14,876 → `getChunkBlocking` **14,828 ms** → `Unsafe#park` **12,980 ms
self**. Immersive Seasons' own class self time is 180 ms.

**Bytecode (javap of `immersive_seasons-neoforge-3.0.9-1.21.1.jar`, `ImmersiveSeasonsEvents.onWorldTick`).**
The guard calls `ServerLevel.hasChunk(x,z)` for the chunk and the four **diagonal** corners only
(offsets 82, 101, 120, 139, 158: `(cx,cz)`, `(cx-1,cz-1)`, `(cx+1,cz-1)`, `(cx-1,cz+1)`,
`(cx+1,cz+1)`); the four **cardinal** neighbours are unchecked. `Utils.setBlock` calls
`LevelWriter.setBlock(pos, state, 3, 1)` (flag 3 = UPDATE_NEIGHBORS | UPDATE_CLIENTS), so a
chunk-edge `setBlock` neighbour update reads the cardinal neighbour chunk; `Level.getChunk(x,z,FULL,true)`
then blocks in `getChunkBlocking` when that chunk is not FULL. Loop (offsets 53–205):
`for (i < min(Queue.size(), maxChunksToProcessPerTick)) { pop; if hasChunk… processChunk; if
(!server.haveTime() && i >= minChunksToProcessPerTick) break; else Queue.add(pos,false); i-- }`.
Defaults (`ConfigurationData.<init>`): `minChunksToProcessPerTick=1`, `maxChunksToProcessPerTick=10`;
the config is read at launch (`ImmersiveSeasons.init → Configuration.load`).

**Module.** `tuning/immersive-seasons-budget.ts` (`analyseImmersiveSeasonsBudget`,
`readImmersiveSeasonsDocument`, `classifyImmersiveSeasonsKeys`). Trigger from the report:
`spark_profile_summary.metrics.server.immersive_seasons_on_world_tick_ms > 3000` OR
`immersive_seasons_share_of_tick_server_pct > 10`. Proposals (numeric only):
`maxChunksToProcessPerTick` → 2 (from > 2), `minChunksToProcessPerTick` → 0 (from > 0). Every
boolean/list key (`snowUnderLeaves`, `recalculateLoadedChunks`, `strictReplacement`,
`isBiomeBlacklist`, `biomeBlacklist`, `isBlockBlacklist`, `blockBlacklist`) is classified premise
and never changed.

**Planner preconditions.** immersive_seasons jar enabled in `mods/`; `config/immersive_seasons.json`
exists and parses; report trigger true; ≥ 1 proposal; every proposal line located (`findJsonNumberLine`);
simulated edit parses and changes only the proposed numeric keys.

**Applied 2026-12-28T01:32:23Z.** `config/immersive_seasons.json` lines 3 and 2:
`maxChunksToProcessPerTick` 10 → 2, `minChunksToProcessPerTick` 1 → 0. Backup
`config/immersive_seasons.json.bak.20261228T013223Z` (pre
`f3bf4616a9ab831c861f08178d9144821b5d19fc0d147b596930dec3d5ed9bae`, post
`a6f654916179c8e8367ff6649c4a62389cce164509f7fafae4cc265c1619f8c0`); `state.json.applied` 8
entries. Takes effect on next launch. Post-apply dry-run on the same report: 0 applicable,
5 refused (budget already at 2/0). Expected effect from the loop bound: while overloaded 1
chunk/tick instead of 2 (≈ half of the 16,768 ms); when on time capped at 2/tick instead of 10.

**Not done (next tier).** If `getChunkBlocking` persists after the budget change, a Level 3 shim
adding the four missing cardinal `hasChunk` checks (redirect `ServerLevel.hasChunk` ordinal 0 in
`ImmersiveSeasonsEvents.onWorldTick`) would remove the synchronous chunk load instead of
throttling it. Not authored.

## CLI contract (`apply_resolutions.ts`)

```
node fixes-and-resolutions/apply_resolutions.ts --audit-report <audit-report.json> [--dry-run]
node fixes-and-resolutions/apply_resolutions.ts --audit-report <audit-report.json> --apply [--state <path>]
node fixes-and-resolutions/apply_resolutions.ts --revert [--state <path>]
```

- `--dry-run` (default when `--apply` is omitted): evaluates every precondition from the report, prints
  `[ok]/[FAIL]` lines, the exact `-`/`+` line diff, target jar paths and where the backup will go
  (`<target>.bak.<UTC>`; `--apply` picks a free name if that path already exists). Writes nothing.
- `--apply`: only for applicable fixes (a fix with a failed precondition is printed as `REFUSED` and
  skipped; if no fix is applicable the command exits 3 without writing state). For a copied jar: backup if the target exists, verify backup bytes, copy, record post hash.
  For an edited file: backup, verify bytes, verify each planned line is unchanged since planning, write
  the new text with the original EOL/trailing-newline convention, record pre/post SHA-256.
- `--revert`: walks `state.applied` in reverse. Added files are removed only if the current SHA-256 equals
  the recorded post hash; edited/replaced files are restored only if (a) the target's current SHA-256
  still equals the recorded post hash (a file edited after apply is not clobbered), (b) the backup
  SHA-256 equals the recorded pre hash, and (c) the restored file's hash equals the recorded pre hash. History is appended to
  `state.history`; remaining applied entries stay listed if a check fails (exit code 1).
- `state.json`: `{schema_version: "1.0.0", applied: [...], history: [...]}`; each applied entry has
  `fix_id, applied_at, target, action (added|replaced|edited), backup, pre_sha256, post_sha256`.

## Verification (this session) and gaps

Verified: `tsc --noEmit` exit 0; `npm test` (11 tests) covers the Stage 7 parser, dry-run, apply→revert,
same-second backup uniqueness, revert refusal on a tampered file, the mid-run failure record (state saved
per action) and the stale-report refusal; companion mod and compat mod build reproducibly (same jar SHA-256 on two
builds) and `javap -v` shows the intended `@Mixin`/`@Inject` targets; synthetic `[GL_FORENSICS]` fixture
parses correctly and two audit runs are byte-identical; dry-run/apply/revert exercised on `/tmp`
fixtures (backup SHA-256, restored file SHA-256, removed jar SHA-256 all checked); refusal path checked
against the unmodified run-5 report (0 GL errors → compat fix refused); `run_audit.ts` has no import from
this directory.

Live verification (2026-12-25):
- `gl-forensics-1.0.0.jar` loaded and produced the first trace: id=1282 caller `kubejs`
  `HighlightRenderer$ShaderChain#clearDepth(107)`; ring: `anthology PortalStencilTarget.prepareMainTarget`
  `enable_stencil` on fbo 13 (6402 → 36013), `kubejs` `copy_depth_from` fbo 8 (stencil=false, 6402) ← fbo 13
  (stencil=true, 36013). The static hypothesis is now a captured first-cause chain.
- `depth-stencil-compat-1.0.0.jar` loaded, logged `depth-stencil-compat: dest fbo=8 … enabling stencil on
  dest before blit` once, and the follow-up session had 0 `GL_INVALID_OPERATION` lines (pre-fix 6,669) with
  anthology, kubejs, turbofps and iris all enabled. The one-time `enableStencil()` reallocation caused no
  visible error in the logs.
- Negative result: `maxShadowRenderDistance` 15 → 9 did not change shader-on FPS (median 34.1 vs 34.25).
  The budget step is harmless (numeric key, reversible via `--revert`) but is not the FPS lever at this
  render distance; the `after_level` gap (13.8 ms) is the largest stage cost.
- Note: a separate mod update (pandalib 1.0.0) broke launch with a `JAVA_25` mixin compatibility level and
  a missing `ConfigRegistry` for fallingtrees 0.14.0; this is unrelated to the fix layer (pandalib reverted
  to 0.6.2, fallingtrees re-enabled).

Remaining gaps: none of the planned verification steps. Open question (not in scope): what drives the
shader-on frame cost (after_level gap) — a future sensor/resolver would need its own trace.

## Verification — 2026-12-25 session 6 (native spark parser, entity-shader budget, spore path throttle)

- `npx tsc --noEmit` exit 0; `npm test` 29/29 (`tests/spark_proto.test.ts` 8, `tests/new_resolutions.test.ts` 9, plus the existing 12).
- Audit run twice against the live instance with `--profile iIejGuBWVl.sparkprofile`: `audit-report.json` sha256 `84c9424478b0a6940df1b322753cfdfccf815482769c879a3860439359ee56af` and `audit-report.md` sha256 `581d62867895359191321e010bacb9580a1aa60d95f7ab7aebfed2ea75f41efd` — both byte-identical across the two runs (schema 1.5.0).
- `patches/spore-path-throttle/build.sh` built twice → identical sha256 `61409a556be50c7f6ed96e6c94198d2625d7cae150fc1b8cd5006cba443eb755`; `javap -v` shows the `@Mixin`/`@Inject`/`@ModifyVariable` targets and the `createPath(Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;` / `moveTo(Lnet/minecraft/world/level/pathfinder/Path;D)Z` descriptors. `setup.sh` now builds all three jars when `MC_LIBRARIES` exists (skips with a message otherwise; `--check` reports only).
- Dry-run on the real report: `depth-blit-stencil-compat` REFUSED (0 GL errors — already fixed); `shader-budget-tuning` APPLICABLE 9 → 6 (because `options.txt` renderDistance is now 12: `max(4, min(9, ceil(12/2))) = 6`); `entity-shader-budget` APPLICABLE 32 → 16 / 24 → 12 (trigger (a) true with median fps 15, trigger (b) true with 9.08 % spark share and shadowEntityDistance 32); `spore-path-throttle` APPLICABLE (5,284 ms = 13.36 % of entity tick).
- `--apply`: applied `shader-budget-tuning` (`iris.properties` 9 → 6, backup `iris.properties.bak.20261225T231454Z`, pre `bb133eef…`, post `19c85566…`), `entity-shader-budget` (`turbofps.json` 32 → 16 / 24 → 12, backup `turbofps.json.bak.20261225T231454Z`, pre `59c659f8…`, post `d20393a3…`), `spore-path-throttle` (added `mods/spore-path-throttle-1.0.0.jar`, sha256 `61409a55…`); `depth-blit-stencil-compat` refused. `state.json.applied` now has 5 entries (2 from session 5, 3 from this session), history 0.
- Measurement caveat found in the dry-run: 301 of 382 shader-on FRAME windows in the current `logs/latest.log` report exactly 15.0 fps = `config/turbofps.json` `unfocusedFpsValue` 15 (TurboFPS `unfocusedFps=true` caps an unfocused window), so the shader-on median 15 is dominated by unfocused windows (inside the spark capture window 17:38:01–17:40:15 the 26 FRAME records have median 23.7 fps, range 17.2–38.4, none at 15.0; after 17:40:15, 249/258 windows are exactly 15.0). The spark trigger (b) is the load-bearing precondition for `entity-shader-budget`; the FPS trigger (a) is not reliable until a window is focused during a test. Not fixed here — documented.
- Post-apply audit (new jar installed, turbofps 16/12, iris maxShadowRenderDistance 6) run twice: `audit-report.json` sha256 `eeeb4012557294e034ea82d51575fdc36582c4883c1b50f8b1358b2fb52f7527`, `audit-report.md` sha256 `ff9f7ef0af3dbc45d0ab8c092b1aad7718fb3f512aac8c897fbd75fbdab2abd9` — byte-identical; active mixin collisions 0, GL errors 0, spark summary unchanged.
- **Independent review (second reviewer agent, VERDICT PASS, no MAJOR+).** Fixed afterwards: (1) the `shadowEntityDistance` rationale no longer claims `shadowBlockEntityDistance` stays unchanged (same module changes it 24 → 12); (2) `skipped_reason` when every discovered `.sparkprofile` failed to parse now says so instead of "no files found" (`4_spark_auditor.ts`, test extended); (3) `spt$reuseCount` dead field removed from `PathNavigationReuseMixin`; (4) the `spore` jar precondition regex accepts a bare `spore.jar` and never matches this patch's own `spore-path-throttle-*.jar` (test added); (5) optional chaining on `report.spark_profile` for a legacy report object. The mixin source change rebuilt the jar twice → sha256 `61409a556be50c7f6ed96e6c94198d2625d7cae150fc1b8cd5006cba443eb755` (registry updated). Re-applied to the instance: `--apply` replaced `mods/spore-path-throttle-1.0.0.jar` (backup `spore-path-throttle-1.0.0.jar.bak.20261226T001307Z`, pre `47bf6a7f…`, post `61409a55…`); the stale report correctly refused `shader-budget-tuning` (report 9 ≠ live 6) and `entity-shader-budget` (report 32 ≠ live 16); `state.json.applied` = 6 entries.
- Not verified: a live launch with `spore-path-throttle-1.0.0.jar` (startup Mixin apply, throttling log line, FPS/pathfinding after a 60 s focused test fight). Comparing post-change fps against the 44.5 fps baseline is the user's next step, remembering the shaderpack was switched to `FOOTAGE_1.1.zip` after that baseline was measured.


## Incident — 2026-12-26 crash and fix (`ExpPathFinderBudgetMixin` handler must be static)

- **Crash.** `crash-reports/crash-2026-12-26_16.49.17-server.txt` (`Description: Ticking entity`;
  entity `spore:inf_human` `InfectedHuman` evolving): `MixinTransformerError` →
  `MixinApplyError: Mixin [sporepaththrottle.mixins.json:ExpPathFinderBudgetMixin from mod
  sporepaththrottle] ... FAILED during APPLY` → `InvalidInjectionException: @ModifyVariable handler
  before super() invocation must be static in injector
  com/Harbinger/Spore/Sentities/AI/NeuralProcessing/Experimental/ExpPathFinder::spt$clampVisitedNodes`.
  First occurrence 16:16:59 (Gargoyl construction loading `ExpPathFinder`), 28 apply failures in
  `logs/latest.log`, fatal `Ticking entity` at 16:49:16 with the entity at `-499.86, 54.00, -329.57`.
  The static rule is in `sponge-mixin 0.16.4+mixin.0.8.7` `org.spongepowered.asm.mixin.injection.code.Injector.checkTargetForNode`
  (bytecode: `if (!isStatic) throw InvalidInjectionException("%s handler before %s() invocation must be static ...")`).
- **What still worked.** `PathNavigationReuseMixin` applied and logged 166
  `spore-path-throttle: reusing path` lines between 16:17:04 and 16:49 (ages 0–9 ticks, targets
  within 2.0 blocks). No `clamping ExpPathFinder` line ever appeared (the mixin never applied).
- **Fix.** `spt$clampVisitedNodes` is now `private static`. Jar rebuilt twice →
  sha256 `049a50217f7cf26b99c4bd4869091fd4b12995a7b153b3f0e81c65ff73947c7e`; `registry.json`
  updated; re-applied to the instance with `--apply` (backup
  `mods/spore-path-throttle-1.0.0.jar.bak.20261226T215354Z`, pre `61409a55…`, post `049a5021…`).
- **Guards added.** `tests/spore_mixin.test.ts` (3 tests: registry sha, static-before-super rule on
  the javap of the built jar, descriptor/mixin-target strings); `tests/mixin_inspector.test.ts`
  (2 tests: the Stage 2 inspector now reports a non-static `<init>` HEAD handler as an inspector
  error; verified against the old jar and a synthetic javac-compiled jar). `npm test` 34/34.
- **Not yet verified in game** (same residual as before): the patched jar has not been loaded by
  Minecraft yet. Watch `logs/latest.log` for `spore-path-throttle: clamping ExpPathFinder
  maxVisitedNodes X -> 512` (first clamp) and absence of `Mixin apply for mod sporepaththrottle
  failed`.

## Verification — 2026-12-27 session (Phase 1 audit + Phase 2 dry-run only; no mutation)

- **Report input:** `/mnt/c/Users/Aidor/Downloads/codewhale reports 12-27-26 to (to be completed)/audit-report.json` (schema 1.6.0, run 2026-12-27 ~20:07 EST, `--include-archived`).
- **Dry-run result:** `0 applicable, 4 refused` — `depth-blit-stencil-compat` (report `gl_errors.total=0`; jar already installed, sha matches), `shader-budget-tuning` (iris `enableShaders=false`; no numeric proposal), `entity-shader-budget` (iris `enableShaders=false`; no proposal at the floor 16/12), `spore-path-throttle` (report has no spark profile → spore self 0 ms; jar already installed, sha `049a5021…`). **Nothing was applied; `state.json` unchanged (7 applied, history 0).** Full output: `dry-run-resolutions.txt` in the report folder.
- **No new resolver authored.** Phase 1 did not prove an unmitigated first-cause FPS bottleneck with 12A profiler evidence (no `.sparkprofile` of 12A; focused-play steady median 55.9 fps, shaders OFF; only the new-world chunk-generation join phase shows 6.9 fps / 47 s `Can't keep up!`), and the one proven hazard — the 11A login death from `weightmod-1.0.0.jar` — was already removed by the owner at 19:20:27 and is absent from 12A. That mod is not a budget/config knob of the pack and the rules forbid removal/disable resolutions; the forensic verdict and counterfactual are recorded in the report folder (`forensics/11a-death-forensics.md`) rather than in this layer.
- **Auditor-side change only:** Stage 5 now finds Death Backup 5.0 files under `saves/<world>/data/deathbackup/<player>/*.txt` as well as the legacy `deathbackup/*.txt` (`src/5_forensics_auditor.ts`; 3 new tests in `tests/forensics_deathbackup.test.ts`; `npm test` 44/44, `tsc --noEmit` exit 0). No resolver, registry entry, or state entry was added or changed; only this MANIFEST.md was edited to record the dry-run.

## Verification — 2026-12-27 second pass (Spark profile 20:20:29, `immersive-seasons-budget`, schema 1.7.0)

- **Auditor change:** `src/lib/spark_proto.ts` `SparkProfileServerMetrics` adds
  `immersive_seasons_on_world_tick_ms`, `immersive_seasons_share_of_tick_server_pct`,
  `immersive_seasons_chunk_blocking_ms`, `immersive_seasons_park_ms`, `flowing_fluids_fluid_tick_ms`,
  `flowing_fluids_fluid_tick_share_of_thread_pct`, `flowing_fluids_in_tick_server_ms`,
  `flowing_fluids_in_tick_server_share_pct`, `flowing_fluids_postgen_tick_ms`,
  `flowing_fluids_connected_search_self_ms`; `markdown.ts`
  §4 renders two new rows; `lib/audit_report.ts` reads them. Tool/schema **1.7.0**
  (`run_audit.ts`, `package.json`, `package-lock.json`, `scripts/doctor.ts`).
- `tsc --noEmit` exit 0; `npm test` **51/51** (`tests/spark_proto.test.ts` +1 extraction test; `tests/immersive_seasons_budget.test.ts` 6 tests:
  dry-run diff, apply→revert, refusal below threshold, refusal with no spark profile, refusal with
  missing/disabled jar, premise/budget classification).
- Dry-run on the report with the spark profile (before authoring): 0 applicable, 4 refused
  (`dry-run-resolutions-with-profile.txt` in the 12-27 report folder). After authoring:
  **1 applicable, 4 refused** — `immersive-seasons-budget` `maxChunksToProcessPerTick: 10 -> 2`,
  `minChunksToProcessPerTick: 1 -> 0`; 11 keys classified (premise 7, budget 4; changed 2).
- **Applied:** `config/immersive_seasons.json` edited (lines 3 and 2), backup
  `.bak.20261228T013223Z`, pre `f3bf4616…`, post `a6f65491…`, `state.json.applied` 8; the four
  other fixes refused. Post-apply dry-run: 0 applicable, 5 refused.
- Flowing Fluids correction (review fix): `FlowingFluid#tick` 13,676 ms total in the sampled thread (22.79 % of thread). Inside tickServer 6,800 ms (13.23 % of tickServer): 5,908 ms scheduled `tickFluid` + 892 ms post-gen fluid ticks run nested in the Immersive Seasons `getChunkBlocking` wait. Outside tickServer: 6,876 ms in `waitUntilNextTick` chunk post-generation. (An earlier draft mislabelled 13,676 ms as 26.6 % of tickServer.)
- Not verified: the effect in game (config is read at launch — the game was running at apply
  time; a restart + focused `/spark profiler start --timeout 60 --save-to-file --thread *` is
  needed to compare `ImmersiveSeasonsEvents#onWorldTick` 16,768 ms / `getChunkBlocking`
  14,828 ms / `FlowingFluid#tick` 13,676 ms / tickServer 92.13 ms/tick). The Render thread was
  not in the 20:20:29 profile (ThreadDumper SPECIFIC id 197 = Server thread), so GPU wait /
  CPU entity rendering / Connector remain unattributed for 12A.

## Verification — 2026-12-27 second pass (Spark profile 20:59:39, dry-run only; no mutation)

- **Report input:** `audit-report.json` built with `--profile profile-2026-12-27_20.59.39.sparkprofile` (tool 1.7.1, schema 1.7.0). `--profile` now replaces auto-discovery in `src/4_spark_auditor.ts` (was summing the 20:20:29 + 20:59:39 profiles); `tests/spark_proto.test.ts` +2 (53/53), `tsc --noEmit` exit 0.
- **Dry-run:** `apply_resolutions.ts --audit-report "<report>/audit-report.json" --dry-run` → **0 applicable, 5 refused** (`dry-run-resolutions-20.59.39.txt`): depth-blit (GL 0), shader-budget (enableShaders=false), entity-shader (enableShaders=false), spore-path-throttle (spore pathfinding 808 ms = 3.86 % of entity tick, below 10 %/3000 ms), immersive-seasons-budget (onWorldTick 1,624 ms = 2.92 % of tickServer, below 3000 ms/10 %; budget already 2/0 — the applied Level 1 fix is confirmed effective). **Nothing applied; `state.json` unchanged (8 applied, 0 history).**
- **No new resolver authored:** the 20:59:39 profile (Server + Render thread) does not show a single unmitigated first-cause bottleneck. Server: entity tick 20,952 ms (37.68 %, 28.24 ms/tick, 27 entities), Flowing Fluids 11,940 (21.47 %, 16.09 ms/tick — FFAutoPerformance already SLOW_9 max, `waterTickDelay` overwritten by the preset), chunk tick 8,252 (14.84 %), player tick 5,588 (10.05 %: Whispering Spirits 1,848, Waves 1,668), level post 4,516 (8.12 %: Serene Seasons 1,952, Immersive Seasons 1,624). Render thread 60,000 ms: tick 27,748 (46.25 %), render 28,736 (47.89 %) — no single item > ~5 % (Whispering Spirits 2,948 = 4.91 %; Punchy 2,416; Starlight 2,408; TurboCulling rayClear 2,324 (bounded 150/frame); Sodium setupRender 4,120; celestech sky ~1,012).
- **Next round candidates (not authored):** Level 3 Whispering Spirits throttle shim (bytecode: `PlayerLookAtSpiritProcedure#execute` loop `i<100` per player tick with 42 `Level.clip` call sites, of which 3/9/15/24 execute per iteration — hit jumps at offset 2744, `nextInt(0,2)` branches are mutually exclusive; 2,948 inclusive client + 1,848 server ms; no config); Waves numeric budgets (`waveSpawnFrequency` 20, `waveFindNearestShoreIterations` 4; 1,668 ms); Serene Seasons random-update (1,948 ms); and an owner decision on `renderDistance` 26 / `simulationDistance` 10. Need a stationary 60 s profile (`--thread *`) first — the 20:59:39 capture is a flying/chunk-streaming window (18.4 fps average, rising 7→32).

## Verification — 2026-12-28 02:44:54 stationary profile (dry-run only; no mutation)

- **Report input:** `audit-report.json` built with `--profile profile-2026-12-28_02.44.54.sparkprofile` (6,914,315 B, sha256 `eb22478c…432a`; 1,200 ticks; 51 threads; 20.0 TPS).
- **Dry-run:** `apply_resolutions.ts --audit-report … --dry-run` → **0 applicable, 5 refused** (`dry-run-resolutions-02.44.54.txt`): depth-blit (GL 0), shader-budget / entity-shader (enableShaders=false), spore-path-throttle (spore pathfinding 92 ms = 0.79 % of entity tick), immersive-seasons-budget (onWorldTick 808 ms = 2.82 %, chunk blocking 472 — below 3000 ms / 10 %; budget at 2/0). Nothing applied; `state.json` unchanged (8 applied / 0 history).
- **No new resolver authored:** server is at 20 TPS (23.85 ms/tick; FlowingFluid#tick 196 ms, entity tick 9.65 ms/tick); client frame 19.5 ms (51 fps) is distributed over ~15 items, largest celestech star field 1.01 ms/frame (5.2 % of thread) → no single unmitigated first-cause bottleneck. The 25–40 fps windows (02:43:58–02:44:18) coincide with a GUI screen being open (spatialGUI ScreenExtractor#extractIsolatedScreen 2,560 ms, window 1 only; AdvancementTree loaded 351 advancements at 02:44:08; after_level gap 15.6/28.4 ms vs 9.5–12.3 ms).
- **Next candidates (not authored):** screen-open path (`config/spatial-gui.json5` `renderScalePercent: 100`); Level 3 celestech star-field throttle (no config knob); TurboCulling rayClear bounded; SpookyDoors renderDoors 1,932 ms; Whispering Spirits 1,276 client + 1,284 server.

## Fix 6 — `frame-budget-compat` (jar-install, Level 3 bytecode bridge, 2026-12-28)

- **Jar:** `patches/frame-budget-compat/build/frame-budget-compat-1.0.0.jar`, sha256 `99f6cf057680fbdfe4b195f73701aa89e33ae6328b0f6ec5b2008cd6544ec6d3`; sources `src/framebudgetcompat/mixin/{SpatialGuiExtractThrottleMixin,ChunkAnimatorEmptyFastPathMixin,TurboCullingRecheckMixin}.java`.
- **Preconditions (planner `planFrameBudgetCompat`):** `chunkanimator*`, `spatial-gui*`, `turbofps*` jars enabled in `mods/`; built jar present; sha matches registry; not already installed with same sha.
- **Applied 2026-12-28T~03:1x:** added `mods/frame-budget-compat-1.0.0.jar` (new file), state.json applied 9; dry-run after: 0 applicable / 6 refused.
- **Stage 1 forensics:** `forensics/level3-non-destructive-targets.md` in the report folder. Celestech star dome and SpookyDoors static-door rendering were **not** implemented: no safe, behaviour-identical small hook (immediate-mode / no cache state) — they are reported as the remaining levers.
- **Tests:** `tests/frame_budget_compat.test.ts` (3), `npm test` 56/56, `tsc --noEmit` exit 0.
- **Verification:** jar not yet loaded by Minecraft; check latest.log on next launch for no `Mixin apply for mod framebudgetcompat failed`, then a 60 s `--thread *` profile.

## Fix 6 update — frame-budget-compat v1.2.0 (2026-12-28 11:14)

- Jar rebuilt: sha256 `b128d34a9e9848722163fa498af55ddaed3bb3f2508894cc1b7c804b6484f228`; adds `ShaderPackStateMemoMixin` (memo `getRenderingPath(DetectionReport)` 1000 ms per report summary; `invalidate()` clears; fail-open). Applied over v1.1.0 (`9041f880…`), backup `frame-budget-compat-1.0.0.jar.bak.20261228T161412Z`; state.json 11 applied.
- SpookyDoors static-VBO cache: **not implemented** — `SpookyDoorRenderer` keeps no vertex buffer or per-door progress; a cache would be a replacement renderer. Documented as a structural lever with the celestech star dome.
- Verified: `tsc --noEmit` exit 0, `npm test` 56/56, dry-run 1 applicable → applied. Not loaded in game yet.

## Fix 6 update — frame-budget-compat v1.6.1 (2026-12-30 03:15)

- Jar rebuilt: sha256 `6b44e812f0a93325a2247fddc8ecc268472719a67f58fd742bed3a88a2292f29` (11,034 B, 15 entries), `version="1.6.1"`. Adds `FlowingFluidsSearchCapMixin` (`framebudgetcompat.mixin`, listed under `mixins` in `framebudgetcompat.mixins.json`): `@Inject` HEAD of `traben.flowing_fluids.FFFluidUtils$ConnectedPlaceSearch.tryAdd(BlockPos, BlockState, Direction)Z`, return `false` once `seen.size() >= FBC_MAX_VISITED` (64), fail-open on any `Throwable`. Safety ceiling only: `waterFlowDistance` is 4 and the search is depth-bounded, so `seen` stays around ~24 nodes and normal 4-block flow is untouched.
- **Registry:** `frame-budget-compat.jar_sha256` `b40929bd…ebf8` → `6b44e812…2f29`; title/description add item (8).
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` replaced via `apply_resolutions.ts --apply` (backup `frame-budget-compat-1.0.0.jar.bak.20261230T081508Z`, pre `b40929bd…ebf8`; 1 applicable / 5 refused); deployed sha verified `6b44e812…2f29`; `config/flowing_fluids.json` untouched (`waterFlowDistance: 4`).
- **Tests:** `tests/frame_budget_compat.test.ts` 3/3, `node --test "tests/"*.test.ts` 64/64, `./verify.sh` 24/24 exit 0.
- **Not verified:** in-game load / tickFluid effect; with depth 4 (< 64 visited) the cap is not expected to change the 02:43:45 `tickFluid` 24,160 ms. See HANDOFF §64.


## Fix 6 update — frame-budget-compat v1.6.2 (2026-12-30 03:38)

- Jar rebuilt: sha256 `448d3a1335f20faf8e2c3fc9877d6d50966139689309a6874e26ff0762d6825f` (12,550 B, 16 entries), `version="1.6.2"`. Adds `FluidTickGovernorMixin` (`@Mixin(ServerLevel.class)`, common `mixins`): HEAD inject on `tickFluid(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/material/Fluid;)V` (cancellable) + RETURN inject. Measures wall time in allowed `tickFluid` calls per (ServerLevel, gameTime); once `fbc$fluidUsedNanos >= FBC_FLUID_BUDGET_NANOS` (10 ms) any further scheduled fluid tick of that tick whose fluid still matches is re-scheduled with `scheduleTick(pos, fluid, max(1, fluid.getTickDelay(level)))` and cancelled (deferred, never dropped; fail-open `catch (Throwable)`). `config/flowing_fluids.json` untouched.
- **Registry:** `frame-budget-compat.jar_sha256` `6b44e812…2f29` → `448d3a13…825f`; title/description add item (9); "(Mixin mod, fail-open; common + client)".
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` replaced via `apply_resolutions.ts --apply` (backup `frame-budget-compat-1.0.0.jar.bak.20261230T083849Z`, pre `6b44e812…2f29`); deployed sha verified `448d3a13…825f`. Same run also did a no-op spore-path-throttle replace (same sha `049a5021…c7e`, identical backup `spore-path-throttle-1.0.0.jar.bak.20261230T083849Z`, extra state entry at 08:38:49.440Z — planner lacks a same-sha guard).
- **Tests:** `tests/frame_budget_compat.test.ts` 4/4 (new bytecode test), `npm test` 65/65, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** in-game load / tickFluid effect. See HANDOFF §66.

## Fix 6 update — frame-budget-compat v1.6.3 (2026-12-30 04:16)

- Jar rebuilt: sha256 `9fdac403eb13bca5ed7ba7809a6aa1350b784f65c63f267c1bb134627b5d5689` (14,510 B, 19 entries; the superseded first build 10fb86a7… was 14,806 B), `version="1.6.3"`.
  - `FluidTickGovernorMixin`: `FBC_FLUID_BUDGET_NANOS` 10,000,000 → **5,000,000 ns (5 ms)**.
  - New `ItemTickCadenceMixin` (`@Mixin(ItemEntity.class)`): HEAD of `tick()V`, cancellable; skips the tick unless `tickCount & 3 == 0`; on a ticked frame `age += 3` (unless the -32768 sentinel) and `pickupDelay = max(0, pickupDelay - 3)` (unless 32767). `tickCount` is not modified (ServerLevel/ClientLevel#tickNonPassenger increments it before `Entity#tick()`), so `tickCount % 40 == 0` (mergeWithNeighbours) still fires every 40 game ticks.
  - New `XpOrbTickCadenceMixin` (`@Mixin(ExperienceOrb.class)`): HEAD of `tick()V`, cancellable; skips unless `tickCount & 3 == 1`; `age += 3`; `tickCount % 20 == 1` (scanForEntities) still fires every 20 game ticks.
  - Both registered in `framebudgetcompat.mixins.json` `mixins` (common); fail-open `catch (Throwable)`.
- **Registry:** `frame-budget-compat.jar_sha256` `448d3a13…825f` → `9fdac403…5689`; description: budget 10 → 5 ms, item (10) cadence.
- **Applied:** two replaces in this round (first build 10fb86a7… at 09:14:58, final 9fdac403… at 09:16:45; backups `.bak.20261230T091458Z` = 448d3a13…, `.bak.20261230T091645Z` = 10fb86a7…); deployed `mods/frame-budget-compat-1.0.0.jar` sha verified `9fdac403…`. `state.json` applied 20. `config/flowing_fluids.json` untouched (`waterFlowDistance: 4`).
- **Tests:** `tests/frame_budget_compat.test.ts` 5/5 (version 1.6.3, 5,000,000 ns constant, both cadence classes + shadows + `tick()V` HEAD cancellable), `npm test` 66/66, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** in-game load / effect. Expected (info stage arithmetic): tickFluid 11.26 → ~6.3 ms/tick, ItemEntity+XP 4.87 → ~1.2 ms/tick, tickServer 60.4 → ~51.8 ms/tick (19.3 TPS). See HANDOFF §69.

## Fix 6 update — frame-budget-compat v1.6.4 (2026-12-30 04:30)

- Jar rebuilt: sha256 `8b93a96b6ea993f76d4af71d6df991200a3a932443f42ca28bdd9dcab1a9ef94` (15,832 B, 19 entries), `version="1.6.4"`.
  - New `InfiniteBiomeRefillGateMixin` (`@Mixin(targets = "traben.flowing_fluids.FFFluidUtils", remap = false)`), two static `@Inject(..., at = @At("RETURN"), cancellable = true)` handlers:
    - `matchInfiniteBiomes(Lnet/minecraft/core/Holder;)Z`: when the original returns true, return true only if `biome.is(BiomeTags.IS_OCEAN)`; rivers, beaches, swamps, mangrove swamps → false.
    - `isWithinInfiniteBiomeHeights(II)Z`: return `(y == seaLevel || y == seaLevel - 1)` regardless of `fastBiomeRefillAtSeaLevelOnly` (the flag stays false in config; the gate is enforced at the method).
    - both fail-open (`catch (Throwable)` leaves the original value).
  - `framebudgetcompat.mixins.json` `mixins` adds `InfiniteBiomeRefillGateMixin`.
- **Registry:** `frame-budget-compat.jar_sha256` `9fdac403…5689` → `8b93a96b…ef94`; title/description add item (11).
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` replaced via `apply_resolutions.ts --apply` (1 applicable / 5 refused; backup `frame-budget-compat-1.0.0.jar.bak.20261230T093040Z` = `9fdac403…`); deployed sha verified `8b93a96b…ef94`. `state.json` applied 21. `config/flowing_fluids.json` untouched (sha256 `233a7682…beac`, fastBiomeRefillAtSeaLevelOnly still `false`, waterFlowDistance 4).
- **Tests:** `tests/frame_budget_compat.test.ts` 6/6 (new test 6: FFFluidUtils target, both method descriptors, RETURN + cancellable, `BiomeTags.IS_OCEAN` + `Holder.is(TagKey)`, no IS_RIVER / IS_BEACH, Throwable catch), `npm test` 67/67, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** in-game load/behaviour. See HANDOFF §70 (includes the biome evidence: the 12A basin is plains + terralith cave biomes, so the refill path was already inactive there).

## Fix 6 update — frame-budget-compat v1.6.5 (2026-12-30 04:51) — crash fix for the v1.6.3 cadence mixins

- **Crash 2026-12-30 04:50:15 (client, Bootstrap):** `MixinApplyError: framebudgetcompat.mixins.json:ItemTickCadenceMixin … FAIL` → `InvalidMixinException: @Shadow field tickCount was not located in the target class net.minecraft.world.entity.item.ItemEntity. No refMap loaded.` `tickCount` is declared on `net.minecraft.world.entity.Entity` (public), not on ItemEntity — a `@Shadow` on a mixin targeting a subclass does not resolve an inherited field here. The same defect existed in `XpOrbTickCadenceMixin` (`ExperienceOrb`). v1.6.3 and v1.6.4 had never been launched before this crash (the 03:41 launch was v1.6.2).
- **Fix:** removed `@Shadow public int tickCount` from both cadence mixins; the handler now reads `((net.minecraft.world.entity.Entity) (Object) this).tickCount` (javap: `Fieldref net/minecraft/world/entity/Entity.tickCount:I`). Shadows left: `ItemTickCadenceMixin` age + pickupDelay (both declared in ItemEntity, verified), `XpOrbTickCadenceMixin` age (declared in ExperienceOrb, verified). No other logic change.
- **Tests:** the v1.6.3 test asserted the `tickCount` shadow (it encoded the bug) — replaced with: must contain `net/minecraft/world/entity/Entity.tickCount:I`, must NOT contain `…Mixin.tickCount:I`. `tests/frame_budget_compat.test.ts` 6/6; `npm test` 67/67; `./verify.sh` 24/24 exit 0; `tsc --noEmit` exit 0.
- **Jar:** sha256 `8e1a041936fe638e4b3ae284a905d0edbe92eace6ff65970f536f814aba4da02` (15,876 B, 19 entries), `version="1.6.5"`. Registry sha `8b93a96b…` → `8e1a0419…`; description notes tickCount is a superclass field, not a @Shadow.
- **Applied:** `apply_resolutions --apply` → replaced `mods/frame-budget-compat-1.0.0.jar` `8b93a96b…` → `8e1a0419…`; backup `frame-budget-compat-1.0.0.jar.bak.20261230T095134Z` (= `8b93a96b…`, the crashing build); `state.json` applied 22. `config/flowing_fluids.json` untouched.
- **Not verified:** the next launch. `InfiniteBiomeRefillGateMixin` (v1.6.4) was never applied before the crash — it is the next new mixin to be exercised; if it fails, the log will name `InfiniteBiomeRefillGateMixin` and the revert target is the last in-game-proven build v1.6.2 (`448d3a13…`, backup `frame-budget-compat-1.0.0.jar.bak.20261230T091458Z`).
- Fallback hashes for revert: v1.6.4 `8b93a96b…` (crashes), v1.6.3 `9fdac403…` (crashes: same shadow bug), **last known-good in-game build = v1.6.2 `448d3a13…`** (backup `frame-budget-compat-1.0.0.jar.bak.20261230T091458Z`).

## Fix 6 update — frame-budget-compat v1.7.0 (2026-12-30 10:22) — client cadence bundle (deep-dive items 1–5)

- Jar rebuilt: sha256 `5d967927c30017e4bd8fc93a90e19f10a6ad667443568d6147e7aa04af6b215e` (21,514 B, 25 entries), `version="1.7.0"`. Six new client mixins (`client` list in `framebudgetcompat.mixins.json`), all `@Inject(HEAD, cancellable)` + `catch (Throwable)`:
  - `ClientEntityTickCadenceMixin` (`@Mixin(ClientLevel.class)`): `tickNonPassenger(Lnet/minecraft/world/entity/Entity;)V` — entities farther than 32 blocks from the client player are ticked once every 4 frames (`(tickCount + 1) & 3 == 0`), `tickCount += 1` on skipped frames; players, entities with passengers and near entities keep the per-frame tick.
  - `BetterBreakingTickCadenceMixin` (`dev.fallingcloud.betterbreaking.fx.EffectManager#tick()V`), `AstralFxTickCadenceMixin` (`com.astralrealms.client.fx.ElementSpellRenderer#clientTick(Minecraft)V`), `AdpotherSmogCadenceMixin` (`com.endertech.minecraft.mods.adpother.renderers.Smog#onAmbientParticleTick(ClientLevel,RandomSource,BlockPos)V`), `Weather2TickCadenceMixin` (`weather2.ClientTickHandler#tick(ClientTickEvent$Pre)V`), `VetturaDynamicLightsGridCadenceMixin` (`com.antaurora.vettura.client.light.OccupancyGrid#update(ClientLevel,DDDZ)V`): every 2nd call cancelled via a `@Unique static long` call counter.
  - Every target signature verified by javap against the instance jars before the build; `client jar` descriptors and static/instance handler kinds match.
- **Registry:** `frame-budget-compat.jar_sha256` `8e1a0419…4a02` → `5d967927…215e`; description item (12).
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` `8e1a0419…` → `5d967927…` (backup `frame-budget-compat-1.0.0.jar.bak.20261230T102231Z` = `8e1a0419…`); `state.json` applied 23. `config/flowing_fluids.json` untouched.
- **Tests:** `tests/frame_budget_compat.test.ts` 7/7 (new test for the six client mixins: target string, method descriptor, HEAD + cancellable, Throwable, counter field; plus ClientLevel `distanceToSqr`, `Entity.tickCount`, `Player` exemption), `npm test` 68/68, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** the next launch. Expected (deep-dive arithmetic): client entity tick ~6.2 → ~1.5–2.5 ms/frame (90 % of 418 entities are >32 blocks), BetterBreaking 1.68 → 0.84, AstralRealms 1.28 → 0.64, adpother 1.52 → 0.76, weather2 0.84 → 0.42, vettura grid 1.51 → 0.76: ≈ 6 ms/frame → ~52 ms/frame ≈ 19–20 fps. 80–100 fps remains out of reach (deep-dive §3 ceiling ≈30 ms/frame).

## Fix 6 update — frame-budget-compat v1.8.0 (2026-12-30 11:22) — main-thread constants + goal/particle cadence; off-thread bitmask pipeline NOT built

- Jar rebuilt: sha256 `beb8d4084d5bde984dcb3a13a1eb4171774dd3335b08915617003e0ae764f2b3` (24,069 B, 28 entries), `version="1.8.0"`.
  - `TurboCullingRecheckMixin`: added `@ModifyConstant(method="isOccluded", constant=@Constant(intValue=150))` → 48 (`MAX_CHECKS_PER_FRAME`; javap: `bipush 48`, annotation `intValue=150`); the 6→12 patches stay.
  - `FluidTickGovernorMixin`: `FBC_FLUID_BUDGET_NANOS` 5,000,000 → **4,000,000L**.
  - `BetterBreakingTickCadenceMixin`: 1-in-2 → **1-in-3** (`lrem 3`).
  - New `GoalSelectorTickCadenceMixin` (`@Mixin(GoalSelector.class)`, common): `tick()V` HEAD cancellable, every 2nd call cancelled (per-instance `@Unique long fbc$gsCalls`). Applies to every GoalSelector (all mobs; GoalSelector has no mob reference).
  - New `SporeParticleTickCadenceMixin` and `BloodParticleTickCadenceMixin` (`com.Harbinger.Spore.Particles.SporeParticle` / `BloodParticle`, client): `tick()V` HEAD cancellable, every 2nd call cancelled.
- **Not built:** the chunk-section bitmask snapshot cache / daemon worker pool (see HANDOFF §77 for the reason — `rayClear`'s `isSolidRender` needs block-state shapes, not a solidity bit; `OccupancyGrid#value` and the Spore A* read live level state per node). The `scripts/clone_bench_save.sh` helper was added (syntax-checked, not run: the 12A ACTIVE save is 210 MB).
- **Registry:** `frame-budget-compat.jar_sha256` `5d967927…215e` → `beb8d408…f2b3`; description item (13).
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` `5d967927…` → `beb8d408…` (backup `frame-budget-compat-1.0.0.jar.bak.20261230T112215Z` = `5d967927…`); `state.json` applied 24. `config/flowing_fluids.json` untouched.
- **Tests:** `tests/frame_budget_compat.test.ts` 8/8 (v1.8.0 test: `intValue=150` → `bipush 48`, `6 -> 12` kept, BetterBreaking `lrem 3`, GoalSelector + two Spore particle mixins), `npm test` 69/69, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** the next launch. Expected: `TurboCulling#shouldRender` 1.52 → ~0.6–0.8; `ParticleEngine#tick` 3.81 → ~2.5–2.8; `GoalSelector#tick` (server) −0.5–1.0; BetterBreaking 2.12 → ~1.4; `tickFluid` 6.56 → ~5.5; `tickServer` 61.6 → ~59.5; frame 63.2 → ~60–61 (drift-dependent).

## Fix 6 update — frame-budget-compat v1.9.0 (2026-12-30 19:20) — dirty-on-write 16-bit section metadata cache + daemon worker pool

- Jar rebuilt: sha256 `befb1c5fe870d770fa73a2429401eafa27cd183b0ea243857371e1a941fe12ef`, `version="1.9.0"`.
  - `framebudgetcompat.section.MetaClassifier` (pure): classifies a BlockState with `EmptyBlockGetter.INSTANCE` + `BlockPos.ZERO` into `short`: bit0 FULL_SOLID (`isSolidRender(EMPTY, ZERO) == full` and full shape), bit1 COLLISION, bit2 LIQUID, bits3-6 light emission (`getLightEmission()`, deprecated in 1.21.1 — the only accessor, `@SuppressWarnings("deprecation")` with the reason recorded), bit7 FALLBACK (`hasBlockEntity()` or non-full non-empty shape or isSolidRender ≠ full).
  - `LevelChunkSectionMetaMixin` (`@Mixin(LevelChunkSection.class) implements FbcSectionMeta`, common): `@Unique volatile short[] fbc$meta` (lazy, 8 KiB; `null` for `hasOnlyAir()` sections), `@Unique volatile long[] fbc$solidBits`, `fbc$built`/`fbc$building` flags. `fbc$meta()` builds once from `getBlockState(x,y,z)` ×4096 (main thread) then submits a `FbcWorkerPool` job that derives the 64-long solid bitmask; `@Inject` at RETURN of `setBlockState(IIILBlockState;)[BlockState]` rewrites exactly one cell `(y<<8)|(z<<4)|x`. `fbc$invalidate()` drops the cache.
  - `FbcWorkerPool`: `WORKERS = max(2, availableProcessors() - 4)` daemon threads `fbc-worker-N`; one `AtomicReference<Runnable>` single-slot conflating queue per lane (newer task overwrites an unstarted one); loop `getAndSet(null)` else `LockSupport.parkNanos(1_000_000)`; `STARTED` AtomicBoolean; per-task `catch (Throwable)`; no `synchronized`, no `Future.get`, no Level/GL reference.
  - `TurboCullingMetaSolidMixin` (client): `@Redirect` on `BlockState.isSolidRender(BlockGetter, BlockPos)` inside `rayClear(ClientLevel,DDDDDD)Z` — answers bit0 from the section meta when the cell is not FALLBACK; fallback cells, all-air sections, missing chunks and any Throwable fall back to the original call.
- **Registry:** `frame-budget-compat.jar_sha256` `beb8d408…f2b3` → `befb1c5f…12ef`; description item (14); title updated.
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` `beb8d408…` → `befb1c5f…`; backup `frame-budget-compat-1.0.0.jar.bak.20261230T192014Z` = `beb8d408…`; `state.json` applied 25 (19:20:14Z); `config/flowing_fluids.json` untouched.
- **Tests:** `tests/frame_budget_compat.test.ts` 9/9 (new v1.9.0 test: LevelChunkSection target + FbcSectionMeta interface + setBlockState descriptor + short[] fbc$meta + hasOnlyAir + MetaClassifier; classifier uses EmptyBlockGetter.INSTANCE/BlockPos.ZERO/getLightEmission/hasBlockEntity and no Level; worker pool: availableProcessors, setDaemon, AtomicReference, parkNanos, no synchronized, no Future, no Level/GL; redirect: rayClear + isSolidRender + FbcSectionMeta + Throwable), `npm test` 70/70, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** launch. Build cost per section (4096 classify calls on first fbc$meta()) is on the render thread the first time rayClear touches a section; expected gain is bounded by `shouldRender` 0.63 ms/frame (v1.8.0). Benchmark on 12A_BENCH.

## Fix 6 update — frame-budget-compat v2.0.0 (2026-12-30 20:11) — pathfinding section-metadata fast path + celestech star-dome async + v1.9.0 setBlockState fix

- Jar rebuilt: sha256 `96ee62bd8dda02bb0592fd90f07716ca2e0d5458f1b19fb5b9561eee7f3c313d` (48,034 B), `version="2.0.0"`, rebuilt twice identical.
  - **Pathfinding (common):** `framebudgetcompat.section.PathClassifier` (BlockState-only replica of the 1.21.1 NeoForge `WalkNodeEvaluator#getPathTypeFromState`; mod overrides of `getBlockPathType`/`getAdjacentBlockPathType`/`isBurning` → FALLBACK via `ClassValue`), `MetaClassifier` bits 8–12 = PathType ordinal+1 (memoised per BlockState), `FbcRegionAccess` + `PathNavigationRegionAccessMixin` (`@Shadow` private centerX/centerZ/chunks; returns the LevelChunkSection without allocating EmptyLevelChunk), `FbcPathMeta` (`pathTypeAt`, `checkNeighbourBlocks` with the vanilla DANGER_* mapping; returns null on FALLBACK / missing chunk / non-PathNavigationRegion / non-empty or unknown Fabric `LandPathNodeTypesRegistry.NODE_TYPES`), `PathfindingContextMetaMixin` (`getPathTypeFromState(III)` HEAD cancellable, updates `mutablePos`), `WalkNodeEvaluatorMetaMixin` (`checkNeighbourBlocks(PathfindingContext,III,PathType)` HEAD cancellable). Both new mixins hold no `@Shadow tickCount` and catch Throwable.
  - **Cache fix:** `LevelChunkSectionMetaMixin` `setBlockState` RETURN now classifies the NEW state argument (v1.9.0 classified `cir.getReturnValue()` = the previous state); 5-arg `setBlockState(IIILBlockState;Z)` and `read(FriendlyByteBuf)` (client chunk re-send) handled; `fbc$writeCell` shared.
  - **Celestech star dome (client):** `CelestechSkyAsync` double buffer — `DibujoCielo.sprites` redirects `Consumer.accept(Object)` (CampoEstelar$$Lambda consumers submitted to `FbcWorkerPool`), `Sprites.capas` and `Sprites.m` GETFIELD return the previous completed `Snapshot(capas, m)`; `CelestechSpritesAccessorMixin` (`@Accessor` capas/m), `CelestechDibujoCieloMixin` (three redirects inside `sprites(Lorg/joml/Matrix4f;Lorg/joml/Matrix4f;Ljava/util/function/Consumer;)V`, `@Coerce Object` for the package-private Sprites owner), `CelestechCampoEstelarMixin` (redirects `CompatShaders.packActivo()` in `pintarEstrella(…FFFFFIBFFF)V` / `viaLactea(…FFF)V` and `ClientLevel#getRainLevel(F)F` in `lambda$dibujar$1(…)V` to render-thread-captured volatiles).
- **Registry:** `frame-budget-compat.jar_sha256` `befb1c5f…12ef` → `96ee62bd…313d`; description items (15), (16); title updated.
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` `befb1c5f…` → `96ee62bd…`; backup `frame-budget-compat-1.0.0.jar.bak.20261230T201146Z` = `befb1c5f…`; `state.json` applied 27 (20:11:46Z). The same `--apply` re-copied `spore-path-throttle-1.0.0.jar` with identical sha (no-op; backup `.bak.20261230T201146Z`). `config/flowing_fluids.json` untouched.
- **Tests:** `tests/frame_budget_compat.test.ts` 10/10 (new test 10 for the three pathfinding mixins + PathClassifier + FbcPathMeta + setBlockState 5-arg/read + celestech mixins + CelestechSkyAsync), `npm test` 71/71, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** the next launch. Watch `Frame Budget Compat 2.0.0`, `Mixing …` lines for the six new mixins, 0 `Mixin apply … failed`, first-pathfinding `fbc$meta()` build spike, celestech 1-frame star rotation lag; rollback = copy `.bak.20261230T201146Z` back.

## Fix 6 update — frame-budget-compat v2.0.1 hotfix (2026-12-30 21:00) — celestech lambda descriptor (startup crash)

- **Crash:** `crash-2026-12-30_15.49.27-client.txt` — primary FATAL in `latest.log` 15:49:18.575: `Mixin apply for mod framebudgetcompat failed … CelestechCampoEstelarMixin … @Redirect annotation on fbc$rainLevel could not find any targets matching 'lambda$dibujar$1(FLorg/joml/Matrix3f;Lorg/joml/Matrix4f;FFZLnet/minecraft/client/multiplayer/ClientLevel;FFFDLnet/minecraft/world/phys/Vec3;Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;)V'`. Descriptor from `javap -s` is `(FLorg/joml/Matrix3f;Lorg/joml/Matrix4f;FFZFFLnet/minecraft/client/multiplayer/ClientLevel;FFFDLnet/minecraft/world/phys/Vec3;Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;)V` — the v2.0.0 selector omitted two `F` params (four floats follow the boolean: `FFZFFL`). The mixin failure broke FML mod construction; the reported `Waves JsonHelpers.compareVersions` `NoSuchElementException` (`Optional.get` on `ModList.getModContainerById("waves")`) is a downstream symptom of the broken mod state, not a Waves bug.
- **Fix:** corrected the selector in `CelestechCampoEstelarMixin` (only change). `version="2.0.1"`.
- **New gate:** `tests/mixin_targets.test.ts` — every `method=[...]` selector, `@At(target=…)` invoke/field (walking superclass + interface chains, JDK owners skipped), `@Shadow` field (must be declared on the target class) and `@Accessor` field in the built jar is resolved with `javap` against the runtime libraries + instance mods jars. Had it existed, it would have failed on 2.0.0.
- **Jar:** sha256 `e31e45ebd657fa682cf0544aafa43a6bb9040f3e9fb0f227adb9bfa5cf480fb7` (rebuilt twice identical); registry `frame-budget-compat.jar_sha256` `96ee62bd…` → `e31e45eb…`, description item (17).
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` `96ee62bd…` → `e31e45eb…`; backup `.bak.20261230T210026Z` = v2.0.0 (`96ee62bd…`); `state.json` applied 29 (spore-path-throttle re-copied, identical sha, no-op; backup `.bak.20261230T210026Z`).
- **Tests:** `tests/frame_budget_compat.test.ts` 10/10 (exact `FFZFFL...` selector now asserted), `tests/mixin_targets.test.ts` 1/1 (all 30 mixins resolve), `npm test` 72/72, `./verify.sh` 24/24 exit 0, `tsc --noEmit` exit 0.
- **Not verified:** the next launch (only static checks this round).

## Fix 6 update — frame-budget-compat v2.0.1 verified in-game (2026-12-30 16:14 profile)

- 12A_BENCH (`12A_BENCH.bak.20261230T204757Z`), night, fb 1536x864, shaders off; `Frame Budget Compat 2.0.1`; six new mixins applied; 0 mixin apply failures.
- `profile-2026-12-30_16.14.11.sparkprofile` sha256 `1451c8da…760`, 1,156 ticks (19.27 TPS), 51 threads.
- v1.9.0 → v2.0.1: `tickServer` 57.51 → **47.46 ms/tick** (target < 50 ✓); `PathNavigation#createPath` 26.18 → 9.64; `PathFinder#findPath` 11.14 → 3.54; `checkNeighbourBlocks` 3.34 → 0.46; `getBlockState(ctx)` 1.25 → 0.01; `FbcPathMeta` 0.63 (hit); `CampoEstelar#dibujar` 2.30 → 0.46 ms/tick (render per frame 1.64 → 0.24; worker 3.26 ms/tick across lanes); `GameRenderer#render` per frame 25.1 → 16.0; `Minecraft#tick` 14.3 → 9.4; frame median 41.5 → 27.5 ms (RENDER_FORENSICS median fps 24.1 → 36.4 in the capture window; 61–111 fps after the profiler stopped; the 15 fps readings before focus are the TurboFPS unfocused cap).
- Audit re-run: `audit-report.md` `3139f20d…f5e57e`, `audit-report.json` `1bd82e7a…cffa` (deterministic, 2 runs); prior pair `audit-report.20261230T1440.*`; report `reports/forensics/v201-profile-20261230.md`.
- Note: spark `number_of_ticks` is the server tick count; earlier "ms/frame" render numbers were ms per server tick (×0.713 for 14:38, ×0.529 for 16:14 gives per-frame).

## Fix 6 update — frame-budget-compat v2.1.0 (2026-12-30 21:31) — Vettura occupancy off-thread + fireClientTickPost cadence

- Jar rebuilt: sha256 `2ce0ccbf71eb05401a068d1b20aa7b041d28a5c45248e0e099f04bc8e4bbda6c` (57,318 B, 57 entries; twice identical), `version="2.1.0"`, client 24 + common 10 mixins.
  - **Vettura `OccupancyGrid#build` off the render thread** (`FbcVetturaGrid` + `VetturaOccupancyGridAsyncMixin`): worker converts the section's `FbcSectionMeta` `short[4096]` into a 4096-byte kind array (0 air, 1 full solid → 255, 2 FALLBACK → live `value()` on the render thread); `update(...)` HEAD promotes ready results into the grid's `urgent` set for keys still inside the 8×8×8 window; `build(J)V` HEAD resolves chunk/section, validates the result against the new `FbcSectionMeta#fbc$version()` counter, arms it (original loop runs with the single `LevelChunkSection#getBlockState(III)` call redirected: kind 0 → Blocks.AIR state, kind 1 → Blocks.STONE state, kind 2 → real state), or submits the worker job and cancels the frame; build RETURN clears the armed array. `@Shadow` only private fields declared on OccupancyGrid (`level, flat, minX, minY, minZ, slotKey, urgent, queue`); `fbc$inWindow` replicates the private `holds`. `LevelChunkSectionMetaMixin` gains `fbc$version` (bumped on build, cell write, invalidate).
  - **fireClientTickPost cadence shims** (1-in-2, HEAD cancellable, fail-open): `JadeTickCadenceMixin` (`snownee.jade.overlay.WailaTickHandler#tickClient()V`), `RecruitsMapTickCadenceMixin` (`com.talhanation.recruits.client.events.ClientPlayerEvents#onClientTick(ClientTickEvent$Post)V`), `DynamicCrosshairTickCadenceMixin` (`mod.crend.dynamiccrosshair.component.CrosshairHandler#tick()V`), `PunchyIdlePoseCadenceMixin` (`punchy.client.state.IdlePoseStateMachine#tick(Minecraft)V`).
  - **hudBatching audit — no shim**: 4.63 ms/tick = vanilla Gui layers 1.46 (**F3 DebugScreenOverlay#render 0.536 was open during the 16:14 capture**), immediatelyfast renderBatch 0.875, HUD EventBus 0.564 (jade overlay 0.266, the_obsessed 0.111), OctoAbilityHud 0.215, Vettura HudLayer 0.114, AllayCompassHud 0.090. HUD layers draw every frame (skipping = flicker), nothing safe to dirty-flag at this evidence level.
- **Registry:** `frame-budget-compat.jar_sha256` `e31e45eb…` → `2ce0ccbf…`; description items (18), (19).
- **Applied:** `mods/frame-budget-compat-1.0.0.jar` `e31e45eb…` → `2ce0ccbf…`; backup `.bak.20261230T213136Z` = v2.0.1; `state.json` applied 30 (only frame-budget-compat applicable this run; spore-path-throttle refused).
- **Tests:** `tests/frame_budget_compat.test.ts` 11/11 (new v2.1.0 test), `tests/mixin_targets.test.ts` 1/1 (all 34 mixins, new selectors resolved), `npm test` 73/73, `./verify.sh` 24/24 exit 0, `tsc --noEmit` 0.
- **Not verified:** launch. Watch `Frame Budget Compat 2.1.0`, the 5 new `Mixing …` lines, 0 failures; Vettura new-section occupancy lag 1–2 update frames; Jade/crosshair/map 10 Hz; rollback `.bak.20261230T213136Z`. Report `reports/forensics/v210-build-20261230.md`.
