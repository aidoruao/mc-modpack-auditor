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
