# mc-modpack-auditor

A deterministic, **read-only** forensic auditor for modded Minecraft instances (NeoForge / Forge / Fabric-style layouts). It implements the investigation workflow used to diagnose a real crash loop — silent log spam, a static Mixin collision, a decoupled Render/Server thread hang, and JVM/profiler evidence — as a repeatable CLI.

It never writes to the instance directory. It only reads files, inflates ZIP/JAR entries in-process for Stage 6, and runs `zipinfo`, `unzip`, and JDK `javap` against the instance's `mods/*.jar` files.

## Verified impact (zero mods removed, zero settings lowered)

Measured on one 1.21.1 NeoForge instance (12A ACTIVE, 164 active mods, `renderDistance 26`,
`simulationDistance 10`, shaders off), same world and config before/after each change. Every
number comes from a SHA-256-pinned Spark `.sparkprofile` (`--thread *`) or `[GL_FORENSICS]` /
`[RENDER_FORENSICS]` line; the per-profile sha256 and the patch for each row are in
[METHODOLOGY-COMPOSITION.md](METHODOLOGY-COMPOSITION.md) and the Spark profile folder of the audit
report. Zero mods removed, zero settings lowered.

| Finding (Spark profile or GL trace) | Before | After |
|---|---:|---:|
| Server `tickServer` (1,200 ticks) | 92.13 ms/tick (9.17 TPS) | **23.85 ms/tick (20.0 TPS)** |
| `Immersive Seasons` `ImmersiveSeasonsEvents#onWorldTick` | 16,768 ms (32.6 % of `tickServer`) | **1,452 ms** (`getChunkBlocking` 4,592 → **476 ms**) |
| `Spatial GUI` 3D screen extraction (`ScreenExtractor#extractIsolatedScreen`) | 3,080 ms (screen open) | **852 ms** |
| `Whispering Spirits` look-at raycast loop (`PlayerLookAtSpiritProcedure#execute`) | 1,392 ms client / 1,284 ms server | **404 ms / 416 ms** |
| `Hardcore True Darkness` `ShaderPackState#getRenderingPath` (per-tick `File#isFile`) | 536 ms (404 ms in `WinNTFileSystem`) | **12 ms** |
| `GL_INVALID_OPERATION` depth-blit spam | 6,669 errors / session | **0 errors** |
| `SpookyDoors` `SpookyDoorRenderer#getDoorLight` lightmap samples | 448 ms | **116 ms** |
| Mods removed / render distance reduced | — | **0 mods removed; `renderDistance 26`, `simulationDistance 10` kept** |

Reference patches that produced these numbers: `depth-blit-stencil-compat` (Level 3),
`immersive-seasons-budget` (Level 1 numeric budget 10→2 / 1→0: `onWorldTick` 16,768 → 1,624 ms) followed
by the Level 3 cardinal `hasChunk` guard in `frame-budget-compat` (1,624 → 1,452 ms; `getChunkBlocking`
4,592 → 476 ms at profile `13.06.15`), `spore-path-throttle` (Level 3), and `frame-budget-compat`
(Level 3, seven fail-open client mixins, `v1.6.0`).

## 3-command quick audit (read-only)

```bash
node src/run_audit.ts --discover
node src/run_audit.ts --instance "/path/to/instance" --profile "/path/to/profile.sparkprofile" --out ./reports
node fixes-and-resolutions/apply_resolutions.ts --audit-report ./reports/audit-report.json
```

1. `--discover` lists the Minecraft instances found in the known launcher locations.
2. The audit writes `reports/audit-report.md` and `reports/audit-report.json` without touching the
instance (add `--include-archived` to scan archived logs, `--live-dump` for a `jcmd` thread dump).
3. The third command is a dry-run: it prints each fix's preconditions, exact diffs and `.bak.<UTC>`
paths; nothing is written until you pass `--apply` (and `--revert` restores it, hash-verified).

## For modpack devs & server admins

The tracked rules (`rules/known_patterns.json`) and patches (`fixes-and-resolutions/registry.json`)
are **reference implementations for one instance** — Spore, Immersive Seasons, Spatial GUI,
TurboFPS, Hardcore True Darkness are this pack's measured causes, not a fixed product. Keep your
own rules and fixes in the git-ignored `local/` overlay so `git pull` never conflicts with them:

- [`local/patterns.example.json`](local/patterns.example.json) — copy to `local/patterns.json` to add
  your own log-spam rules, JVM flag pairs and `.sparkprofile` suspects (same-id entries override the
  base, new ones are appended sorted; the base file is never modified).
- [`local/registry.example.json`](local/registry.example.json) — copy to `local/registry.json` to
  register custom fixes as a `kind: "config-tuning"` (Level 1 numeric key) or `kind: "jar-install"`
  (Level 3 Mixin jar with sha256 and optional `requires_mods`) entry — no TypeScript, same gates
  (dry-run, `.bak.<UTC>`, SHA-256 in `state.json`, revert).
- [`LOCAL-CUSTOMIZATION.md`](LOCAL-CUSTOMIZATION.md) — the full veteran guide: Mixin hygiene, where to
  go beyond the reference seven shims, measurement discipline, and the five fixed invariants.


## Quick start (one command)

WSL2, Linux, or macOS:

```bash
git clone https://github.com/aidoruao/mc-modpack-auditor.git
cd mc-modpack-auditor
./setup.sh
```

`setup.sh` checks the machine and installs whatever is missing — Node.js >= 22.18 (via nvm/fnm/volta if present, else NodeSource/Homebrew/distro packages), `unzip` + `zipinfo`, a JDK (`javap`), and the optional dev dependencies (`npm ci`). It uses `apt-get`, `dnf`, `pacman`, `zypper`, `brew`, or `apk` depending on the system, then runs `scripts/doctor.ts` to print a pass/fail checklist and exits non-zero if anything required is still missing. It never touches a Minecraft instance directory and is safe to re-run.

```bash
./setup.sh --check       # verify only, install nothing
./setup.sh --skip-dev    # skip npm ci (the auditor itself needs no npm packages)
node scripts/doctor.ts   # same checklist without the installer
node scripts/doctor.ts --json   # machine-readable checklist for CI
```

The full checklist (always printed by `scripts/doctor.ts`): OS/WSL/distro, Node version, `unzip`, `zipinfo`, `javap`, optional `jps`/`jcmd`/`git`/`npm`, dev deps, repo files, `rules/known_patterns.json` parsing, and a live smoke test of `src/run_audit.ts --help`.

Note for Windows users: run the commands inside WSL2 or Git Bash (the auditor shells out to `unzip`/`zipinfo`/`javap`). If a Windows-side JDK is installed but WSL has none, `./setup.sh` installs one in WSL.

## What it does

Eight stages, one report:

1. **`src/1_log_sanitizer.ts`** — Strips and deduplicates high-frequency log spam (e.g. 61k `GL_INVALID_OPERATION` lines, `Non-quad face found in model`, `Unknown recipe category`) into exact counts with first/last timestamps and line numbers. It extracts the **first** root-cause `MixinTransformerError` / `InjectionError` block in `logs/latest.log` (instead of the downstream `NoClassDefFoundError` cascade), including the failing mixin config/class/handler/mod, the `@ModifyConstant` conflict line that preceded it, the triggering mod, and the cascade counts.
2. **`src/2_mixin_inspector.ts`** — Static JAR collision detector. Lists every `*.jar` (and `*.jar.disabled`) in `mods/` with `zipinfo`, reads each `*.mixins.json` with `unzip -p`, then runs `javap -v -p` on the declared mixin classes to parse `@Mixin` targets/priority and handler annotations (`@ModifyConstant`, `@Redirect`, `@Inject`, `@ModifyArg`, `@ModifyVariable`, MixinExtras injectors). It flags two mods modifying the same target class + method + constant (or redirect target) with overlapping priorities and at least one required injection (`require >= 1`, explicit or from `injectors.defaultRequire`). Enabled-jar collisions and "would collide if re-enabled" disabled-jar collisions are reported separately. It also flags handlers Mixin would reject at class load: a non-static injector handler targeting `<init>` at `HEAD` (`handler before super() invocation must be static`, reported under `errors`).
3. **`src/3_thread_forensics.ts`** — Detects decoupled hangs: a `Render thread` logout marker (`Stopping JEI`, `ClientPlayerNetworkEvent$LoggingOut`) with no subsequent `Server thread` `Stopping server` / `Stopping singleplayer…` line and no server-thread activity afterwards. It reports the last Server-thread event (including DEBUG-only lines from `debug.log`, and Mixin `Mixing X from Y into Z` detail), `spark` `Timed out waiting for world statistics` events with intervals, and `Can't keep up!` lag markers. `--live-dump` runs `jps -l`, selects Minecraft-like JVMs, runs `jcmd <pid> Thread.print`, saves the dump under the report directory, and summarises the Server/Render thread states and top frames.
4. **`src/4_spark_auditor.ts`** — Audits JVM flags from `logs/instance_audit.txt` (launch history with JVM args) and `minecraftinstance.json` (`javaArgsOverride`, `isMemoryOverride`, `allocatedMemory`, `memoryAllocatedType`): checks the required flag pair `-XX:+UseZGC -XX:+ZGenerational` on the effective last-launch args and reports heap sizing evidence. It also scans spark profiler JSON exports (auto-discovered in `config/spark`, `spark`, `logs`, or passed with `--profile`; when `--profile` is given, auto-discovery is skipped so profiles from earlier sessions in `config/spark` are not summed) for known frame-pacing suspects: `Throwable.fillInStackTrace` in hot paths, blocking GL queries (`glGetIntegerv`, `glGetFloatv`, `glReadPixels`, `glFinish`), heavy entity/block-entity tick, and repeated entity retrieval. It also decodes native Spark `.sparkprofile` protobuf files (`src/lib/spark_proto.ts`; auto-discovered `*.sparkprofile` in the same directories or passed with `--profile`): per-thread inclusive and self time for `Server thread` / `Render thread`, `tickServer` ms/tick, `EntityTickList#forEach` share, Spore pathfinding self-time under the entity-tick subtree, GPU sync wait (`GL32C#nglClientWaitSync`), Iris `NormalHelper#computeFaceNormal` + `BufferBuilder#addVertex`, Spore renderer totals, Immersive Seasons `onWorldTick` (inclusive, its `getChunkBlocking` wait and parked time) and Flowing Fluids `FlowingFluid#tick` + `ConnectedPlaceSearch#addSurroundingPositions` self time, emitted as `spark_auditor.spark_profile_summary` (schema 1.7.0).
5. **`src/5_forensics_auditor.ts`** — Gameplay & death forensics (pure, no shell calls). Parses KubeJS `[FORENSICS]` JSON lines from `logs/latest.log` (and `logs/*.log.gz` with `--include-archived`; malformed lines counted, never fatal): HURT totals/buckets/distance stats/total damage + chronological player HURT events, DEATH records, THREAT_SPAWN counts and closest distance. Scans `saves/*/` for Death Backup files under both `data/deathbackup/<lowercase player>/*.txt` (Death Backup 5.0 on 1.21.1, observed live 2026-12-27) and the legacy `deathbackup/*.txt` (sorted by relative path) and per-save `stats/*.json` (`minecraft:deaths`, `damage_taken`, `damage_blocked_by_shield`, `killed_by`, top 5 `used`). Checks `<instance>/dump/` (Registry Dumper 3000: root entries, item registry `_entries.txt`, registries-written summary) and validates active `config/serilum/starterkit/kits/*.txt` files: line schema, brace balance, duplicate slot keys, and every kit item id against the dumped `minecraft:item` registry (flags unresolved ids).
6. **`src/6_shader_auditor.ts`** — Shader & render pipeline auditor. Parses `config/iris.properties` (`enableShaders`, `shaderPack`, `maxShadowRenderDistance`, the full key=value map, and the file's mtime in UTC); lists `shaderpacks/` entries with sizes and, for each shaderpack zip or directory, locates `shaders/shaders.properties` at the root or one folder deep (`FOOTAGE_1.1a/shaders/...`), extracts `profile.*` lines, keys containing `shadow`, and `#define` shadow/AO/volumetric constants from `Settings.glsl` / `lib/config.glsl`, plus `<pack>.txt` sidecar options; reports `options.txt` render keys next to `maxShadowRenderDistance`. Splits `logs/latest.log` into shader-state segments at `[Iris/]: Using shaderpack: X` and `Shaders are disabled...` lines, assigns every `GL_INVALID_OPERATION` line to a segment, and reports per-segment duration/rate/errors, per-second peak/mean, debug-message texts, `any_errors_with_shaders_disabled`, the 20 lines before the first GL error (falling back to the newest archived session log when `latest.log` has none), and the 20 lines before the first `Non-quad face` spike (>= 50/s). Scans every `.class` entry in `mods/*.jar` (and `.jar.disabled`) plus nested jar-in-jar archives in-process for render-hook tokens (`glBlitFramebuffer`, `glBlitNamedFramebuffer`, `_glBlitFrameBuffer`, `copyDepthFrom`, `glGenFramebuffers`, `glFramebufferTexture`, `GL30.glBlitFramebuffer`, `RenderLevelStageEvent`, `PostChain`, `ShaderInstance`, `IrisApi`), disassembles classes with a blit token using `javap -p -c`, and classifies each call site as `gl_blit`, `gl_state_manager_blit` (GlStateManager wrapper) or `copy_depth_from` (vanilla `RenderTarget.copyDepthFrom` — always a depth-only blit). Mask/filter constants are inferred from straight-line bytecode before the call (so `astemirlib_re PostProcessEngine#blitDepth` shows `GL_DEPTH_BUFFER_BIT`). Dumps `config/turbofps.json` fields and render-relevant flags.

7. **`src/7_gl_trace_auditor.ts`** — GL trace auditor (pure parser, read-only). Consumes the `[GL_FORENSICS] ` JSON lines written by the companion mod `companion-mod/gl-forensics`: for each `GL_ERROR_TRACE` (first occurrence of an OpenGL debug error, with the caller mod/frame, filtered stack and the last render-target mutations `enable_stencil` / `create_buffers` / `copy_depth_from`), aggregates by `(id, message, caller_mod)` with occurrence counts and first/last timestamps, pairs each trace with the mutator mods named in `recent_fbo_mutations`, and reports `by_caller_mod` / `by_mutator_mod`, malformed lines and non-error records. Reads `logs/latest.log` and, with `--include-archived`, `logs/*.log.gz`.

8. **`src/8_world_legitimacy_auditor.ts`** — World legitimacy & survival record (read-only). Reads every save under `saves/` (`level.dat` + `level.dat_old`, `playerdata/*.dat`, `stats/*.json`, `advancements/*.json`, `GameRules`) with the gzip NBT reader `src/lib/nbt.ts`, plus all logs (`latest.log` + `*.log.gz`). Per save: hardcore / allowCommands / GameType / Difficulty / LevelName, whether level.dat differs from level.dat_old (hardcore/allowCommands/GameType), player health/food/xp/abilities (`instabuild`/`mayfly`/`invulnerable`; spectator after a hardcore death is excluded), deaths/killed_by/play time, real (non-recipe) advancements, Nether/End advancements, and the sensitive GameRules that differ from vanilla defaults (`keepInventory`, `doMobSpawning`, `doDaylightCycle`, …) as anomalies. From the logs it extracts LAN openings (`Started serving on <port>`), player command feedback (`[<player>: …]` on the server thread → player commands / game-mode changes / time changes) and command errors (`Incorrect argument for command`, `Unknown or incomplete command`), attributing each to the world named in the most recent `ServerLevel[<name>]` line. A hardcore save is `verdict: "tamper-indicator"` if level.dat shows allowCommands/GameType ≠ 0, changed since old, playerdata shows creative abilities, or its logs show a player command, game-mode/time change, or LAN opening; otherwise `clean` (or `unknown` for non-hardcore saves). Findings are also added to `summary.warnings`. Emitted as `world_legitimacy` in `audit-report.json` and `## 8. World legitimacy & survival record` in Markdown.

`src/run_audit.ts` orchestrates the stages and writes a human-readable Markdown report plus a canonical JSON report. The auditor is read-only and never imports from `fixes-and-resolutions/`.

## Definitions & Architectural Scope

**Information Stage (unbounded read-only sensors).** Static analyzers (`src/1_*.ts` … `src/7_*.ts`) and runtime telemetry probes (`companion-mod/gl-forensics/`, `kubejs/client_scripts/render_forensics.js`) that emit canonical, deterministic evidence into `audit-report.json`. New sensors can be added indefinitely for any modded-Minecraft domain (crashes, FPS/TPS, Mixin bytecode collisions, OpenGL FBO state, network packet spam, input/keybind conflicts) because they are strictly read-only and never mutate the instance.

**Resolution Stage (emergent, precondition-gated resolvers).** Modular, reversible remediation handlers in `fixes-and-resolutions/`, triggered only by signatures verified in `audit-report.json`. A resolver always emerges downstream from a specific information sensor — never from guesswork — and applies the lowest-invasive tier: **Level 1 Budget Step** → **Level 2 Config Align** → **Level 3 Bytecode Bridge** → **Level 4 Owner Escalation**. Every action is `.bak` + SHA-256 backed, dry-run first, and revertable.

**Non-goals (scope boundary).** `mc-modpack-auditor` is an engine-level forensic and remediation suite (crashes, FPS, TPS, Mixin/GL compatibility). It is **not** an in-game GUI/HUD overhaul or a keybind-multiplexer mod (existing mods such as Controlling or KeyBindJS already provide in-game screens and Shift/Ctrl/Alt routing). If a sensor ever detects duplicate keybindings or overlapping controls, the Resolution Stage handles it by deterministic `options.txt`/config keybind remapping or Level 4 escalation — never by injecting unsolicited in-game UI widgets.

**Instance discovery (launcher-agnostic).** `node src/run_audit.ts --discover` scans the known roots of CurseForge, Prism Launcher, MultiMC, PolyMC, Modrinth App, GDLauncher, ATLauncher, Technic and plain `.minecraft` (Windows via `/mnt/c/Users/<user>/AppData/...`, native Linux and macOS paths; `--launcher-root <dir>` adds a custom root) and prints the instances it finds with the directory to pass to `--instance`. Every launcher keeps instances in the same shape (`mods/`, `config/`, `logs/`, `shaderpacks/`), so no launcher-specific code is needed after discovery.

## Requirements

- Node.js **>= 22.18** (runs TypeScript directly via native type stripping; no build step) — or Bun
- JDK `javap` on `PATH` (`javap -version` works)
- `zipinfo` and `unzip` on `PATH`
- `jps` / `jcmd` only if you use `--live-dump`
- Dev dependencies (for `tsc --noEmit`): TypeScript 5.9.3 and `@types/node` 22.x, pinned in `package.json`

Any missing requirement can be installed with `./setup.sh` (see Quick start).

## Install

```bash
npm install          # installs only typescript + @types/node (dev)
npm run typecheck    # tsc --noEmit
```

## Usage

```bash
node src/run_audit.ts --discover                                   # find instances on this machine (all launchers)
node src/run_audit.ts --instance "/path/to/minecraft/instance"
node src/run_audit.ts --instance "/path/to/minecraft/instance" --json
node src/run_audit.ts --instance "/path/to/minecraft/instance" --live-dump
node src/run_audit.ts --instance "/path/to/minecraft/instance" --out ./reports --profile /path/to/spark-profile.json
```

With Bun: `bun run src/run_audit.ts --instance "/path/to/instance"`.

Options:

| Option | Meaning |
|---|---|
| `--instance <path>` | Instance directory to audit (required; read-only) |
| `--live-dump` | Run `jps -l` + `jcmd <pid> Thread.print`; writes `thread-dump-<pid>.txt` into the output directory |
| `--json` | Print canonical JSON to stdout instead of Markdown |
| `--out <dir>` | Output directory for `audit-report.md` and `audit-report.json` (default `./reports`) |
| `--profile <file>` | Spark profiler export to summarize (JSON or `.sparkprofile` protobuf, repeatable); when given, auto-discovery in `config/spark`, `spark`, `logs` is skipped |
| `--include-archived` | Also scan `logs/*.log.gz` for KubeJS `[FORENSICS]` records (Stage 5) and `[GL_FORENSICS]` records (Stage 7) |
| `--discover` | List Minecraft instances in the known launcher locations (CurseForge, Prism, MultiMC, PolyMC, Modrinth, GDLauncher, ATLauncher, Technic, `.minecraft`) and exit; pass any listed `game_dir` to `--instance` |
| `--launcher-root <dir>` | Extra directory to scan with `--discover` (repeatable) |

Every run writes both `<out>/audit-report.md` and `<out>/audit-report.json`; stdout gets Markdown (or JSON with `--json`). Exit code is `0` when the audit completes (findings are reported, not treated as command failure), `2` for usage errors, `1` for I/O or invalid-rules errors.

## Determinism

- Directory traversal is sorted (`readdirSync(...).sort()`); JAR entries, configs, mixin classes and collision participants are processed in sorted order.
- JSON uses `canonicalJson`: object keys recursively sorted, 2-space indent, trailing newline.
- No wall-clock timestamps, random IDs, or host-dependent data are inserted. Every value comes from the input files.
- Run twice against the same inputs and the `.json` / `.md` outputs are byte-identical. (A live instance whose `latest.log` is being written by a running game is a moving input; snapshot the files or run against a copy to reproduce byte-identical evidence.)

## Methodology notes

Companion method documents:
- `METHODOLOGY-LEGITIMACY.md` — Stage 8 world legitimacy: how each signal is read, what would falsify a clean verdict, and what the tool cannot see.
- `LOCAL-CUSTOMIZATION.md` — the veteran guide and overlay architecture: fork the workbench, put your own rules/registry/patches in git-ignored `local/` files (`local/patterns.json`, `local/registry.json`, generic `jar-install` and `config-tuning` local fix kinds), Mixin hygiene, and the invariants that stay fixed.
- `METHODOLOGY-SENSORY.md` — how an offline CLI reads a live game: the seven file-mediated sensory channels (Spark `.sparkprofile` protobuf, `[RENDER_FORENSICS]`, `[GL_FORENSICS]`, logs/crashes, JVM `jcmd` thread dumps, configs/NBT saves, JAR bytecode), the eight-step closed loop (read → attribute → remediate → re-profile → hash-pin), why file mediation prevents hallucination, and the five explicit limits.
- `METHODOLOGY-COMPOSITION.md` — the eight multi-mod composition patterns (single-context optimization, execution-exceeds-interval saturation, isolation-vs-composition scaling, shared-budget contention, main-thread synchronous I/O, silent latency attribution, chunk-border neighbor assumptions, unbounded burst execution), the verified remediation for each, and which of them the auditor detects (profile suspects + static bytecode observations). Findings are worded as evidence + environment + remediation, never as a judgment on a mod author.

### Static Mixin collision logic

- A JAR's `*.mixins.json` gives `package`, the `mixins`/`client`/`server` class lists, and `injectors.defaultRequire` (default `1`).
- `javap -v -p -classpath <jar> <fqcn…>` prints class-level `@Mixin(value=[class L…;], targets=[…], priority=…)` and method-level injector annotations. `javap` shows the annotation values as written; absent `require` means the config default applies; explicit `require >= 0` overrides it.
- Collision key: `Annotation | target class | target method | selector`.
  - `ModifyConstant`: selector is the canonicalized constant spec (`floatValue=20` matches `20.0f`).
  - `Redirect`: selector is `at(value) target` (invocation descriptor).
- Severity:
  - `critical` when at least one participant has `effective_require >= 1` and can be skipped by ordering (equal top priority, or it is below another participant's priority).
  - `shadowed` when all `require=0`, or the single required handler has strictly highest priority (the others are skipped harmlessly).
- Scope: participants from enabled `mods/*.jar` → active collision. Any participant from `mods/*.jar.disabled` → `disabled_potential` ("would collide if re-enabled").
- Limits: static analysis cannot know Mixin config application order (same-priority ordering is runtime-dependent); it scans root-level JAR mixin configs only (not jar-in-jar nested jars); `@Inject`/MixinExtras injectors are counted but not treated as redirect-style collisions.

### Log sanitizer

- `rules/known_patterns.json → log_spam` is an ordered list; each log line is classified by the first matching rule (`raw.includes(match)`), counted once. For each pattern the report gives count, first/last line, first/last timestamp, first sample message, and distinct message variants.
- Root cause: the first line anywhere in `logs/latest.log` containing `MixinTransformerError` or `InjectionError`; the contiguous non-timestamped exception block is parsed for outer and `Caused by:` exception headers, the `Critical injection failure: … method X in config:Class from mod Y failed injection check, (a/b) succeeded. Scanned N target(s)` detail, the nearest prior `conflict. Skipping … already redirected by …` warning, and the triggering `Failed to create mod instance / Failed to register automatic subscribers` line. Downstream `NoClassDefFoundError` counts and failed mod IDs are summarised separately.
- `crash-reports/` is summarised (most recent five files + flags for MixinTransformerError/InjectionError/NoClassDefFoundError presence).

### Thread forensics

- Primary timeline is `logs/latest.log` (fallback `logs/debug.log`); `debug.log` is additionally scanned for the last Server-thread event because DEBUG lines (e.g. Mixin apply events) are not in `latest.log`.
- Decoupled hang = a Render-thread hang marker exists, the Server thread logged no stop after it, and the Server thread produced no further events afterwards. Spark timeouts and their wall-clock intervals (computed from log timestamps) are reported, plus `Can't keep up!` worst lag.

### JVM / profiler

- `logs/instance_audit.txt` (CurseForge launch audit lines `… - Launch attempted … JVM args: …`) gives the latest launch args and the last launch that had explicit args. `minecraftinstance.json` gives `javaArgsOverride` (if non-empty it wins as effective args), `isMemoryOverride`, `allocatedMemory`, `memoryAllocatedType`.
- `zgc_generational` check passes iff effective args contain every token in each required pair (default `-XX:+UseZGC`, `-XX:+ZGenerational`); it reports a historical note when an older launch had them but the latest launch does not.
- Profiler call-tree scan is tolerant: it walks any JSON structure, treating objects with `name`/`className`/`methodName` as nodes and `time`/`totalTime`/`times[0]` as time, then matches node labels against `profiler.suspects`. Spark's profile export UI is the intended source; if no profile files exist the section says so instead of failing.

### Native spark profile (`.sparkprofile`)

- `src/lib/spark_proto.ts` is a dependency-free protobuf wire reader (varint, fixed64, length-delimited) for Spark's `SamplerData` (`lucko/spark` `spark_sampler.proto`): metadata=1 (`start_time`=2, `interval`=3, `end_time`=11, `number_of_ticks`=12), threads=2 (ThreadNode `name`=1, `children`=3, `times`=4, `children_refs`=5), time_windows=6; StackTraceNode `class_name`=3, `method_name`=4, `parent_line_number`=5, `line_number`=6, `method_desc`=7, `times`=8, `children_refs`=9.
- The exporter writes children post-order (children_refs point at lower indices); `total = sum(times)`, `self = total − sum(total(children_refs))`; thread total = sum of the root refs. Out-of-range refs are ignored and counted (`invalid_refs`).
- `*.sparkprofile` files are auto-discovered in `config/spark`, `spark`, `logs`; `--profile <file>` accepts `.sparkprofile` or JSON (a non-`.json` file whose first non-whitespace byte is not `{`/`[` is parsed as protobuf) and replaces auto-discovery (profiles accumulate in `config/spark` across sessions; summing them would mix sessions). A malformed profile is a note in the summary, not a failure.
- Per file: metadata, time_windows, thread count, and for `Server thread` / `Render thread` the top-20 self-time and top-15 inclusive-time labels (`class#method`).
- Aggregated `metrics`: server — `tickServer` total and ms/tick (÷ `number_of_ticks`), `EntityTickList#forEach` share of tickServer, self-time of the Spore subtree (all nodes reachable from a `com.Harbinger.Spore.*` node), Spore self-time under the entity-tick subtree, `net.minecraft.world.level.pathfinder.*` self-time inside the Spore subtree with its shares, and the top-12 package groups by self-time under entity ticks; render — `GL32C#nglClientWaitSync` self-time, `NormalHelper#computeFaceNormal` + `BufferBuilder#addVertex` self-time and share of the Render thread, Spore subtree self share, and the top-10 `com.Harbinger.Spore.Client.*#render` totals.
- Recorded 2026-12-25 profile (`iIejGuBWVl.sparkprofile`, 12,419,005 bytes, interval 4000 ms, `number_of_ticks` 2629, 45 threads): Server thread 133,092 ms; `tickServer` 58,240 ms (22.15 ms/tick); `EntityTickList#forEach` 39,548 ms (67.91 % of tickServer); Spore subtree self 15,496 ms (26.61 %); Spore pathfinding self 5,284 ms (13.36 % of entity tick, 34.1 % of Spore self). Render thread 133,092 ms; `nglClientWaitSync` 18,620 ms (13.99 %, GPU-bound frame); `NormalHelper#computeFaceNormal` 8,352 ms + `BufferBuilder#addVertex` 3,736 ms = 12,088 ms (9.08 %); Spore subtree self 26,384 ms (19.82 %).
- The handoff's hand-written notes quoted slightly different scopes (spore self under entity tick 14,704 ms, pathfinder package 6,132 ms); the summary's figures are the reproducible ones computed by this code, and both agree on the thresholds the resolvers test (pathfinding > 10 % of entity tick, entity shader > 5 % of Render thread).

### Shader & render pipeline (Stage 6)

- `config/iris.properties` is parsed as `key=value` (lines starting with `#` are comments). `mtime_utc` is the input file's mtime in UTC (`statSync().mtime.toISOString()`), not a wall-clock timestamp. `configured_pack_present` compares `shaderPack` with the `shaderpacks/` listing.
- Shaderpacks can be `.zip` archives or directories. `shaders/shaders.properties` is located at the root or nested; the shortest path wins and `shaders_root` is the prefix before `/shaders`. `profile.*` keys go to `profiles` (full values in JSON; Markdown lists names only) and are not repeated in `shadow_keys`. Keys containing `shadow` (case-insensitive) go to `shadow_keys`. `#define` constants in the shaders root's `Settings.glsl` and `lib/config.glsl` are filtered to names containing `shadow`, `ssao`, `aosteps`, `volumetric`, or the words `ao` / `vol`; values keep the token before any `//` comment and `distinct_values` lists every value seen when a conditional defines the same name more than once. `<pack>.txt` sidecars are parsed as `key=value`.
- GL error segments: state changes come from `[Iris/]: Using shaderpack: <pack>` (enabled) and `[Iris/]: Shaders are disabled...` (disabled). Lines before the first state event form an `unknown` segment; `Destroying pipeline` is not itself a state boundary (it precedes the next state-setting line). Every GL error line belongs to the segment whose `[start_line, next_start_line)` range contains it. `duration_seconds` is the difference between segment boundary timestamps; the last segment ends at the last timestamped line of the log. `rate_per_second` = errors / duration. `any_errors_with_shaders_disabled` is true when a `disabled` segment has at least one error. `span_seconds` is last GL error timestamp minus first GL error timestamp (not the whole-log span).
- The first-error context is the 20 raw lines before the first `GL_INVALID_OPERATION` line in `logs/latest.log`; when `latest.log` has none, archived session logs matching `\d{4}-\d{2}-\d{2}-\d+\.log\.gz` are tried newest-mtime first and the source is named. `Non-quad face` lines are counted per clock second; the first second with at least 50 lines is the spike whose first line's preceding 20 raw lines are shown.
- Render-hook inventory: every `.class` entry in every `mods/*.jar` and `mods/*.jar.disabled` is inflated in-process (`src/lib/zip.ts`; methods 0/8, ZIP64 central directory supported) and byte-searched for the token list; counts are class-file counts. Nested jar-in-jar archives (`*.jar` entries inside a mod jar, e.g. `META-INF/jarjar/*.jar`) up to 64 MiB uncompressed are opened in memory and scanned the same way (`nested_jars_scanned`; hits in `nested_jars`); larger nested archives are not read and are listed in `nested_jars_skipped` with their size. Nested blit classes are counted but not disassembled (no mask inference). `GL30.glBlitFramebuffer` is a composite token: the constant pool stores the owner class `org/lwjgl/opengl/GL30` and the method name `glBlitFramebuffer` separately, so a literal search for "GL30.glBlitFramebuffer" never matches. Classes containing any of `glBlitFramebuffer`, `glBlitNamedFramebuffer`, `_glBlitFrameBuffer` (GlStateManager wrapper) or `copyDepthFrom` (vanilla `RenderTarget.copyDepthFrom`, a depth-only blit in 1.21.1: mask 256, filter 9728) are disassembled with `javap -p -c`. Each call site gets a `kind`: `gl_blit` (direct LWJGL call), `gl_state_manager_blit` (GlStateManager wrapper, same mask inference) or `copy_depth_from` (mask/filter implied by vanilla: `GL_DEPTH_BUFFER_BIT`, `GL_NEAREST`; no bytecode inference). For inferred kinds the 32 preceding instructions are scanned backwards for the nearest GL buffer-bit constant (256 / 1024 / 16384 or combinations -> `mask_constant` / `mask_name`) and the nearest filter constant (9728 / 9729), and the preceding 6 instructions are kept as evidence. This is a straight-line heuristic over bytecode: a constant is only attributed when no branch instruction lies between it and the call and the push is not itself a branch target; masks passed in registers, branch-selected constants and switch-selected constants show `n/a`, and an unrelated literal in the window can be misattributed when it happens to be the nearest GL-range constant. `uses_depth_bit` is true when an inferred mask includes `GL_DEPTH_BUFFER_BIT` (256) or when the call is `copy_depth_from`. `depth_blit_candidates` is that filtered list.
- `config/turbofps.json` fields are dumped; `flags` repeats the render-relevant subset (`renderScale`, `renderScalePercent`, `upscaleMode`, `shadowCulling`, culling distances, ...). Missing files/directories produce `exists: false` plus a note instead of an error (`config/iris.properties`, `shaderpacks/`, `options.txt`, `logs/latest.log`, `mods/`, `config/turbofps.json`); unreadable inputs (stat failures, bad archives, javap failures) are collected into `errors` / `notes` rather than swallowed.

### GL trace (Stage 7)

- `[GL_FORENSICS] ` records are JSON objects on one log line. Only `event: "GL_ERROR_TRACE"` records are parsed; other events are counted in `non_error_records`. Lines that contain the prefix but do not parse as JSON objects with a string `event` are counted in `malformed_lines` and never fatal.
- Grouping key: `(id, message, caller_mod)`. The trace keeps the first record's `stack` and `recent_fbo_mutations`; `occurrences` counts all records in the group and `first_timestamp` / `last_timestamp` are computed from the parsed log-line timestamps. `mutator_mods` is the sorted set of non-null `caller_mod` values seen in `recent_fbo_mutations` (the ring-buffer entries captured just before the error), so the caller of the failing blit and the mod that mutated the render target appear in the same trace.
- `by_caller_mod` counts occurrences per caller; `by_mutator_mod` counts occurrences per mutator mod. Traces are sorted by occurrences (desc), then id, message, caller_mod. Missing `logs/latest.log`, absent gl-forensics jar and empty logs produce notes, not errors.

## Companion mod (`companion-mod/gl-forensics/`)

A read-only NeoForge 1.21.1 client Mixin mod (`gl-forensics-1.0.0.jar`) built with `javac --release 21` + `jar` (no Gradle; `build.sh`). It targets, verified with `javap`:

- `com.mojang.blaze3d.platform.GlDebug.printDebugLog(IIIIIJJ)V` (the private static method that logs `OpenGL debug message: {}`): filters `type == 0x824C` (`GL_DEBUG_TYPE_ERROR`) or `severity == 0x9146` (`GL_DEBUG_SEVERITY_HIGH`), dedups by `(id, message)`, and on the first occurrence walks the stack with `StackWalker` (skipping JDK/LWJGL/blaze3d/Mixin/FML/gl-forensics), resolves the first mod frame to a NeoForge modId by matching the class's code-source JAR against `ModList.get().getModFiles()`, and logs one `[GL_FORENSICS]` JSON line.
- `com.mojang.blaze3d.pipeline.RenderTarget.enableStencil()`, `createBuffers(IIZ)V`, `copyDepthFrom(RenderTarget)V` (descriptors verified on `neoforge-21.1.268-client.jar`): records into a 16-entry thread-local ring buffer (`enable_stencil`, `create_buffers`, `copy_depth_from` with `stencil_enabled` and `depth_format` 36013 = `GL_DEPTH32F_STENCIL8` / 6402 = `GL_DEPTH_COMPONENT`); the last 8 entries are attached to each error trace. Nothing in the mod mutates state.
- `build.sh` prints the SHA-256 of the jar; the build is reproducible (`jar --date=2026-01-01T00:00:00Z`). The jar is not installed automatically — copy it into the instance `mods/` (or let a fix layer decision do that; this repo's auditor never writes the instance).

## Fix layer (`fixes-and-resolutions/`) — decoupled from the auditor

Mutation lives only here, never in `src/`. `registry.json` lists four fixes; `apply_resolutions.ts` is the CLI:

```bash
node fixes-and-resolutions/apply_resolutions.ts --audit-report reports/audit-report.json            # dry-run (default)
node fixes-and-resolutions/apply_resolutions.ts --audit-report reports/audit-report.json --apply    # timestamped .bak + SHA-256 in state.json
node fixes-and-resolutions/apply_resolutions.ts --revert                                            # verify + restore
```

- `depth-blit-stencil-compat` (jar-install): installs `patches/depth-blit-stencil-compat/build/depth-stencil-compat-1.0.0.jar`. Its Mixin injects at `RenderTarget.copyDepthFrom` HEAD and, when the source target is stencil-enabled while the destination is not, calls the destination's own `enableStencil()` once so the depth blit no longer mixes `GL_DEPTH32F_STENCIL8` with `GL_DEPTH_COMPONENT`. Preconditions from the audit report: a `depth_blit_candidates` entry for `HighlightRenderer$ShaderChain#clearDepth` and a `Depth formats do not match` GL error; from the instance: kubejs and anthology jars enabled; the built jar's SHA-256 matches `registry.json`.
- `shader-budget-tuning` (config-tuning): `tuning/shader-budget-tuning.ts` reads `RENDER_FORENSICS` FRAME/STAGE records from `logs/latest.log` (v2 shader-on windows are corrected: frames/fps halved, ms doubled; FPS restricted to the dominant framebuffer size), classifies every touched key as premise/budget/presentation per `DETERMINISTIC_AGENT_VERIFICATION.md` §2, and proposes `maxShadowRenderDistance = max(4, min(current, ceil(renderDistance/2)))` — a numeric budget key only. `SHADOW_CASTING`, `enableShaders` and all toggles are never changed. Preconditions: `iris.enable_shaders == true`, configured shaderpack in `shaderpacks/`, `render_forensics_records > 0`, at least one proposal.
- `entity-shader-budget` (config-tuning, level 1): `tuning/entity-shader-budget.ts` reads `config/turbofps.json` (numeric budgets `shadowEntityDistance` / `shadowBlockEntityDistance`), the RENDER_FORENSICS shader-on FRAME windows from `logs/latest.log`, and the report's `spark_auditor.spark_profile_summary` Render metrics. Trigger (OR): shader-on median FPS < 60 or median frame ms > 16.6; or spark entity-shader self (`NormalHelper#computeFaceNormal` + `BufferBuilder#addVertex`) > 5 % of the Render thread with `shadowEntityDistance` > 16. Action: `shadowEntityDistance` 32 → 16 and `shadowBlockEntityDistance` 24 → 12 (line-precise edits; a simulated edit must parse to the same JSON with only those two numeric keys changed). `shadowCulling`, `entityCulling`, `enableShaders`, `SHADOW_CASTING` and every shaderpack toggle are never changed; every turbofps key is classified premise/budget/presentation.
- `spore-path-throttle` (jar-install, level 3): installs `patches/spore-path-throttle/build/spore-path-throttle-1.0.0.jar`. (1) At HEAD of `PathNavigation.createPath(Set<BlockPos>, int, boolean, int, float)` (descriptor verified with javap: `(Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;`), for mobs in `com.Harbinger.Spore.*` that hold a not-done path installed fewer than 10 navigation ticks ago whose target is within 2.0 blocks (`distSqr ≤ 4.0`) of the requested target, return the current path instead of running a full pathfinder sweep. (2) `ExpPathFinder(NodeEvaluator, int)` is clamped so `maxVisitedNodes ≤ 512` (the vanilla follow-range-32 budget). Aggro ranges, attack goals, spawn/despawn caps and the pathfinder itself are untouched; failures fail open to vanilla `createPath`. Preconditions: spore jar enabled in `mods/`, and the report's spark profile shows spore pathfinding self-time > 10 % of entity tick time or > 3000 ms; built jar SHA-256 matches `registry.json`.
- `frame-budget-compat` (jar-install, level 3): installs `patches/frame-budget-compat/build/frame-budget-compat-1.0.0.jar` (v2.0.1, sha256 `e31e45ebd657fa682cf0544aafa43a6bb9040f3e9fb0f227adb9bfa5cf480fb7`; full item list in `fixes-and-resolutions/registry.json` and `fixes-and-resolutions/MANIFEST.md`), client 19 + common 10 Mixins, fail-open: (1) `SpatialGuiExtractThrottleMixin` — `ScreenExtractor.extractIsolatedScreen` 5-arg HEAD: skip when the same Screen was extracted < 33 ms ago (cached ScreenTexture reused; first frame and screen changes always extract); (2) `ChunkAnimatorEmptyFastPathMixin` — `AnimationHandler.getAnimationData(J)` HEAD: return null when `sectionTimeStamps` is empty; (3) `TurboCullingRecheckMixin` — `TurboCulling.isOccluded` `@ModifyConstant` 6→12 frames (long + int); (4) `WhisperingSpiritsThrottleMixin` — `PlayerLookAtSpiritProcedure.onPlayerTick` every 4th player tick; (5) `ShaderPackStateMemoMixin` — Hardcore True Darkness `ShaderPackState.getRenderingPath(DetectionReport)` memoized 1000 ms per report summary (cleared by `invalidate()`). Preconditions: chunkanimator, spatial-gui and turbofps enabled; built jar sha matches registry. v1.9.0 added the dirty-on-write section metadata cache + worker pool (item 14); v2.0.0 adds the pathfinding section-metadata fast path (items 15) and the celestech star-dome async generation (item 16); SpookyDoors door light is memoized by `SpookyDoorLightMemoMixin` (item 6).
- `immersive-seasons-budget` (config-tuning, level 1): `tuning/immersive-seasons-budget.ts` reads `config/immersive_seasons.json` (numeric per-tick budgets `maxChunksToProcessPerTick` / `minChunksToProcessPerTick`) and the report's `spark_profile_summary.metrics.server` Immersive Seasons metrics (`ImmersiveSeasonsEvents#onWorldTick` inclusive, its `ServerChunkCache#getChunkBlocking` wait and `Unsafe#park`). Trigger: onWorldTick > 3000 ms or > 10 % of tickServer (2026-12-27 20:20:29 profile: 16,768 ms = 32.6 % of tickServer, 14,828 ms getChunkBlocking, 12,980 ms park). Action: `maxChunksToProcessPerTick` → 2 and `minChunksToProcessPerTick` → 0 (line-precise edits; simulated edit must parse with only those numeric keys changed). Every boolean/list key (snowUnderLeaves, recalculateLoadedChunks, strictReplacement, blacklists) is premise and never changed. The mod re-reads the config at launch (`ImmersiveSeasons.init → Configuration.load`).
- `--apply` creates `<file>.bak.<UTC>` backups and verifies them byte-for-byte before writing; every action records `pre_sha256`/`post_sha256` in `state.json` (git-ignored). `--revert` restores backups, verifies the recorded `pre_sha256`, removes added jars after checking `post_sha256`, and appends to `state.history`. A fix whose preconditions are not verified in the audit report is refused and not applied. `MANIFEST.md` records the Phase 0 grounding and the architecture rules.

### Observed anomalies (recorded, not fixed)

- **Spark profile 2026-12-28 02:44:54 (12A, stationary, 60 s, 51 threads: Server + Render).** 20.0 TPS; tickServer 23.85 ms/tick (was 74.93 while flying at 20:59, 92.13 pre-IS-fix). 3,077 frames / 60.28 s = 51.0 fps (19.5 ms/frame); 5 s windows dip to 25.3-40.4 fps at 02:43:58-02:44:18 while a GUI screen is open (`spatialGUI ScreenExtractor#extractIsolatedScreen` 2,560 ms only in time-window 1; `AdvancementTree: Loaded 351 advancements` 02:44:08.603; `after_level` gap 15.6/28.4 ms vs 9.5-12.3 ms). Render 39,612 ms (66 %): renderLevel 31,924 (dispatchRenderStage 7,312 — celestech star field 3,108 with acos self 956, realisticdeath RagdollManager 1,284, KubeJS render_forensics 984, weather2 520; TurboCulling rayClear self 2,636; chunk layers 3,420; entity render 3,292; Sodium setupRender 2,612; SpookyDoors 1,932; particles 1,244), HUD 4,380, spatialGUI 2,588; tick 13,648 (Whispering Spirits 1,276, Punchy 1,140, AstralRealms 604, animateTick 1,392); GPU wait 2,640 (0.86 ms/frame); swap 2,480. Server: entity tick 11,580 (9.65 ms/tick), chunk tick 8,440 (tickChunks 5,028, processUnloads 2,468), player tick 3,808 (Whispering Spirits 1,284, Waves 1,096), fireLevelTickPost 2,268 (Serene Seasons 1,096, IS 808), FlowingFluid#tick 196 (settled). Dry-run: 0 applicable / 5 refused; no new resolver (no single first cause; largest named method 5.2 %).
- **Spark profile 2026-12-27 20:59:39 (12A, 60 s, 50 threads: Server + Render thread, `--thread *`).** tickServer 55,600 ms = 74.93 ms/tick (742 ticks, 12.3 TPS; `Can't keep up!` 10,457 ms @20:58:49, 13,720 ms @20:59:18). RENDER_FORENSICS in the same window: 1,112 frames / 60.4 s = 18.4 fps (7.2–32.0), shaders off. Server: entity tick 20,952 (37.7 %, 28.2 ms/tick; 27 top-level entities — Mob#tick 6,828, ItemEntity 1,828, Villager 1,544, …; Spore subtree 3,888 self, pathfinding 808); Flowing Fluids `FlowingFluid#tick` 11,940 (21.5 %, 16.1 ms/tick; auto-perf already SLOW_9 max, config delays overwritten by FF auto-perf); chunk tick 8,252 (14.8 %); player tick 5,588 (10.1 %: Whispering Spirits 1,848, Waves 1,668); fireLevelTickPost 4,516 (8.1 %: Serene Seasons 1,952, **Immersive Seasons 1,624 = 2.92 % — was 16,768 / 32.6 % before the budget fix**); `waitUntilNextTick` 4,384. Render thread 60,000 ms: `Minecraft#tick` 27,748 (46.3 %: tickEntities 13,908 incl. LocalPlayer 4,964 → Whispering Spirits 2,948; fireClientTickPost 8,180 → Punchy 2,416, AstralRealms 1,344; animateTick 2,076; Weather2 1,144) + `GameRenderer#render` 28,736 (47.9 %: renderLevel 25,588 — dispatchRenderStage 4,364, Sodium setupRender 4,120, section layers 3,308, TurboCulling 2,468, Starlight 2,408, entity render 2,400; HUD 2,732; hand 1,552). GPU wait `nglClientWaitSync` 764 ms (1.3 %). Largest named Render-thread methods: Sodium setupRender 4,120 ms incl. (6.87 %, terrain-update aggregate), Whispering Spirits 2,948 (4.91 %, loop i<100 with 42 Level.clip call sites — 3/9/15/24 executed per iteration, no config), Punchy 2,408 (4.02 %), Starlight 2,408 (4.01 %), TurboCulling rayClear self 1,708 / incl. 2,324 (3.87 %); capture is a flying/chunk-streaming window (vehicle `rideTick`, renderDistance 26, chunk workers 28 % busy). Dry-run: 0 applicable / 5 refused (IS below threshold, budget at 2/0).
- **Server-thread Spark profile 2026-12-27 20:20:29 (12A, 60 s, Server thread only).** tickServer 51,408 ms = 92.13 ms/tick (558 ticks, 9.17 TPS, `Can't keep up! 24378ms / 487 ticks` at 20:20:01). Immersive Seasons `ImmersiveSeasonsEvents#onWorldTick` 16,768 ms = 32.6 % of tickServer, 14,828 ms of it `ServerChunkCache#getChunkBlocking` (12,980 ms `Unsafe#park`) via `Utils#setBlock` (flags 3) neighbour updates; javap shows the mod's `hasChunk` guard checks the chunk + 4 diagonal corners only (offsets 82–158), not the 4 cardinal neighbours (inference; the profile does not name the awaited chunk). Flowing Fluids `FlowingFluid#tick` 13,676 ms total in the thread (22.8 % of the sampled thread): 6,800 ms inside tickServer (13.2 % of tickServer; 5,908 tickFluid + 892 post-gen fluid ticks during the IS chunk wait) and 6,876 ms in `waitUntilNextTick` chunk post-generation. Entity tick 11,668 ms = 22.7 % (spread; the_obsessed 460 ms; Spore pathfinding 108 ms = 0.93 %). Chunk tick 7,604 ms = 14.8 %. Player tick 4,064 ms (Whispering Spirits 1,664, Waves 1,360). Profile contains no Render thread (ThreadDumper SPECIFIC id 197) → GPU/CPU-render/Connector unattributed. Level 1 `immersive-seasons-budget` applied: `maxChunksToProcessPerTick` 10→2, `minChunksToProcessPerTick` 1→0 (backup `.bak.20261228T013223Z`).
- **Weight-limit login death (2026-12-27, 11A; solved by mod removal, not by this layer).** Removing FFItemWeight 0.10.5 and adding Real Weight (`weightmod-1.0.0.jar`, Modrinth `realweight`) made 11A die ~15 s after login: `HURT damage_type:"generic" damage_amount:11.0` ×2 (health 20→9→0), no attacker, deathbackup `saves/11A ACTIVE/data/deathbackup/nonobo472/20261227191751.txt`. `WeightMod.onPlayerTick` computes `totalWeight = Σ getPrecisionWeight(stack) × count`; `minecraft:torch` is a `StandingAndWallBlockItem extends BlockItem` so it hits the BlockItem fallback `W_BLOCK_HEAVY = 10.0` (45 torches = 450 kg). With cobblestone 62×10 = 620, andesite 40, dirt 20, … total **1197.9 kg** vs `max_carry_weight 50.0` → excess 1147.9 → `floor((excess−140)/100)+1 = 11` per `tickCount % 20 == 0` (bytecode `WeightMod.java:181–184`). The 19:17:47 tick was absorbed by `ServerPlayer` spawn invulnerability (`spawnInvulnerableTime = 60` in `ServerPlayer.<init>`); hits landed at tick 60/80 (19:17:50.308 / 19:17:51.665). `weightmod` was removed 19:20:27; 12A has neither weight mod and no weight attribute modifiers. Counterfactual: 12A's starter kit computes ~1793.65 kg under the same formula (diamond_block ×16, torch ×64, netherite_block ×8, coal_block ×72) → 17 dmg/tick; do not re-add weightmod without a budget change. Evidence: `forensics/11a-death-forensics.{md,json}` in the 12-27 report folder.
- **EclipticSeasons × Sodium crash (2026-12-27 18:10, world join).** `crash-2026-12-27_18.10.03-client.txt`: `MixinTransformerError` → `InjectionError: Critical injection failure: Callback method eclipticseasons$getColorsForESLeaves(...) in eclipticseasons.mixins.json:compat.sodium.Mixin_ColorSource from mod eclipticseasons failed injection check, (0/1) succeeded` at `Sodium DefaultColorProviders.adapt` ← `BlockRenderCache.<init>`. Ecliptic Seasons was removed 18:11; not in the 12A mod list. Same pattern as the 2026-12-26 `ExpPathFinder` crash: a mixin whose target signature changed under the installed Sodium.
- **12A focused-play baseline (2026-12-27 19:35–19:42, shaders OFF, renderDistance 26, fb 1536x793).** 339 windows, 86 focused, 253 unfocused 15.0 fps cap (turbofps `unfocusedFpsValue`). Join/world-load phase (11 windows): fps median 39.2, min 6.9, ms_max 2635; steady phase (74 windows): fps median 55.9 (p10 44.5, p90 78.3), stage-gap medians `after_level` 10.35 ms, `after_cutout_blocks` 2.58, `after_sky` 2.56. `Can't keep up!` 15× 19:35:38–19:42:12 (worst 47,271 ms / 945 ticks, new-world chunk generation). `spore-path-throttle` active: 196 `reusing path`, 1 clamp 768→512, 0 mixin failures; GL errors 0; `gl-forensics` loaded (silent because it emits only on GL errors). Heap 5978M / 6624M (90.2 %) at 20:00:24, ZGC generational flags present, no GC pause lines, AllTheLeaks "No memory leak detected!". After 19:42:36 the window was unfocused/paused (Render thread in `turbofps$limitUnfocused`); no `.sparkprofile` of 12A exists yet — next: `/spark profiler start --timeout 60 --save-to-file` while focused.
- **Iris × anthology join-time burst (2026-12-25 17:14:50–17:15:01, shaders on, world join).** 2× `GL_INVALID_OPERATION: Invalid format` from Iris `IrisRenderSystem.copyTexImage2D` ← `RenderTargets.copyPreHandDepth(226)` and 302× `The source and destination internal formats are not compatible` from `DepthCopyStrategy$Gl43CopyImage` ← `copyPreHandDepth(228)`. gl-forensics traced caller `iris`; the ring shows turbofps `beginLevel` + anthology `enable_stencil` on fbo 187 (819x614), then a resize to 1536x793; 0 errors for the remaining 4 minutes. The first Iris error (17:14:50.486) precedes the compat line (17:14:50.697). Not the depth-format bug and not the shim.
- **GPU-bound vs CPU entity-shader split.** The Render thread's largest leaf is `GL32C#nglClientWaitSync` (18,620 ms, 13.99 % — waiting for the GPU at current shader settings); the CPU entity-shader cost is `NormalHelper#computeFaceNormal` (8,352 ms) + `BufferBuilder#addVertex` (3,736 ms) = 9.08 % of the Render thread. `entity-shader-budget` targets the CPU-side shadow-entity submission (TurboFPS distances), not the GPU wait.
- **Spore pathfinding leaf analysis.** Thread-wide self-time: `PathfindingContext#getBlockState` 1,884 ms, `WalkNodeEvaluator#checkNeighbourBlocks` 1,656 ms (4,812 ms inclusive), `NodeEvaluator#isBurningBlock` 1,068 ms. Inside the Spore subtree: `getBlockState` 1,664 ms, `checkNeighbourBlocks` 1,444 ms (4,224 ms inclusive), `isBurningBlock` 940 ms, `getFloorLevel` 380 ms, `getPathTypeFromState` 304 ms; the whole `net.minecraft.world.level.pathfinder` package is 6,024 ms self (15.23 % of the entity-tick subtree) and 5,284 ms inside the Spore subtree. This is what `spore-path-throttle` targets.
- **`Can't keep up!`** at 17:29:32 (2,340 ms / 46 ticks) and 17:29:50 (3,843 ms / 76 ticks) coincide with `Changing simulation distance to 10, from 0` (world join chunk-load).
- **FPS baseline** (v3.1 FRAME records, fb 1536x793, shader on, in-world focused windows 17:12–17:19): median 44.5 fps (mean 42.8, p25 35.7, p75 48.8, max 65.1; 18/34 windows in 40–50); shader-off median 77–81.

## Evidence chain — spark profile finding → mixin → verified result

Each row is one measured cause, the fail-open client shim that targets it (all in
`fixes-and-resolutions/patches/frame-budget-compat/`, built into `frame-budget-compat-1.0.0.jar`
v2.0.1, sha256 `e31e45ebd657fa682cf0544aafa43a6bb9040f3e9fb0f227adb9bfa5cf480fb7`), and the before/after
numbers from two consecutive 60 s `--thread *` Spark profiles of the same world (12A ACTIVE,
renderDistance 26, shaders off). Profile sha256 in the forensic report folder.

| Finding (profile) | Measured before | Mixin (v) | Verified after | Profile |
|---|---:|---|---:|---|
| `Hardcore True Darkness` `ShaderPackState#getRenderingPath` re-stats the config file every tick (404 ms in `WinNTFileSystem#getBooleanAttributes0`) | 536 ms / 60 s | `ShaderPackStateMemoMixin` (v1.2.0) — memo per report summary, 1000 ms, cleared by `invalidate()` | 12 ms | `11.35.17` sha256 `6a9e8975…2706` |
| `Whispering Spirits` `PlayerLookAtSpiritProcedure#execute` runs a `for (i<100)` raycast loop every player tick | 1,392 client / 1,284 server ms | `WhisperingSpiritsThrottleMixin` (v1.1.0) — every 4th player tick (`tickCount & 3`) | 404 / 416 ms | `12.28.58` sha256 `b3df2d81…05b8` |
| `SpookyDoors` `SpookyDoorRenderer#getDoorLight` samples the lightmap 8× per door per frame | 448 ms | `SpookyDoorLightMemoMixin` (v1.4.1) — 512-cap map per (pos, state, level), 4-tick bucket | 116 ms | `12.28.58` sha256 `b3df2d81…05b8` |
| `Spatial GUI` `ScreenExtractor#extractIsolatedScreen` re-extracts the 2D Screen every frame (33 ms time gate never fired — one extract takes > 33 ms) | 3,080 ms (screen open) | `SpatialGuiExtractThrottleMixin` (v1.5.0) — call-count gate: every other call, 100 ms safety, new Screen extracts immediately | 852 ms | `12.47.08` sha256 `38ab5c97…c088` |
| `Immersive Seasons` `ImmersiveSeasonsEvents#onWorldTick` guards the chunk + 4 diagonals, not the 4 cardinals → `setBlock` neighbour updates block in `ServerChunkCache#getChunkBlocking` | 5,604 ms onWorldTick, 4,592 ms blocking | `ImmersiveSeasonsCardinalMixin` (v1.6.0) — `@Redirect` on `ServerLevel.hasChunk(II)Z` ordinal 0, centre + 4 cardinals | 1,452 ms, 476 ms blocking | `13.06.15` sha256 `dbf6af6a…ead8` |
| `TurboFPS` `TurboCulling#isOccluded` re-runs the block-state raycast every 6 frames per entity | `rayClear` self 2,636 ms | `TurboCullingRecheckMixin` (v1.0.0) — `@ModifyConstant` 6 → 12 frames (long + int) | `rayClear` self 1,004–1,200 ms (scene-dependent) | `12.28.58` |
| `ChunkAnimator` `AnimationHandler#getAnimationData(long)` map lookup per section per layer even when nothing animates | 428 ms in `Long2ObjectOpenHashMap#get` | `ChunkAnimatorEmptyFastPathMixin` (v1.0.0) — return null when the map is empty | **no-op in practice**: the map is not empty (entries persist), lookup is a real hit (528–1,780 ms) | `13.06.15` |

Other measured causes that are **not** a mixin: server-side `FlowingFluid#tick` 13,040 ms after a large water
spread (`flowing_fluids` auto-perf at SLOW_9 = waterTickDelay 20 / lava 48 / spread 4, no per-tick block cap;
`LevelTicks` 14,544 → 200 ms once settled), Immersive Seasons per-tick chunk budget (`immersive-seasons-budget`
Level 1: max 10 → 2, min 1 → 0; 16,768 → 1,452 ms), and the distributed render list (no single item ≥ 2.2 ms/frame).
System model: `docs`/report `forensics/system-lag-model.md`.

## Extending the catalogue

Edit `rules/known_patterns.json`:

- `log_spam`: add `{ "id", "label", "match" }` (substring match against the raw line, ordered; first match wins).
- `jvm.required_pairs`: add more required flag pairs.
- `profiler.suspects`: add patterns (substring match against node labels) with a stable `id`.
- Collision annotation names live in `mixin.collision_annotations` (currently `ModifyConstant`, `Redirect`; collision-key extraction is implemented for these two).

## Repository layout

```
mc-modpack-auditor/
├── setup.sh                       one-command installer/ensurer (bash bootstrap)
├── package.json
├── tsconfig.json                  strict TypeScript, noEmit, NodeNext
├── rules/known_patterns.json      pattern catalogue
├── scripts/
│   └── doctor.ts                  requirement checklist (exit 1 if not ready)
└── src/
    ├── 1_log_sanitizer.ts
    ├── 2_mixin_inspector.ts
    ├── 3_thread_forensics.ts
    ├── 4_spark_auditor.ts
    ├── 5_forensics_auditor.ts     gameplay/death forensics, save + kit validation
    ├── 6_shader_auditor.ts        Iris/shaderpack/GL-error/render-hook pipeline auditor
    ├── 7_gl_trace_auditor.ts      [GL_FORENSICS] GL error trace parser (Stage 7)
    ├── run_audit.ts               CLI entrypoint
    └── lib/
        ├── instance.ts            log file loading
        ├── logline.ts             log line / timestamp parser
        ├── markdown.ts            Markdown report renderer
        ├── report.ts              report type
        ├── launchers.ts           launcher-agnostic instance discovery (--discover)
        ├── rules.ts               rules schema + validation
        ├── spark_proto.ts         native Spark .sparkprofile protobuf reader + metrics
        ├── util.ts                command runner, canonical JSON, utils
        └── zip.ts                 dependency-free ZIP reader (methods 0/8, ZIP64 CD)
companion-mod/gl-forensics/        read-only NeoForge Mixin mod (GL error call stacks + FBO mutation ring)
companion-mod/render-forensics/    KubeJS client telemetry script (render_forensics.js, sha256 pinned in the README)
fixes-and-resolutions/             mutation layer: registry.json, MANIFEST.md, apply_resolutions.ts,
├── patches/depth-blit-stencil-compat/   copyDepthFrom stencil-format compatibility Mixin mod
├── patches/spore-path-throttle/         Spore path-reuse + ExpPathFinder budget Mixin mod
├── tuning/shader-budget-tuning.ts       budget-only maxShadowRenderDistance analysis
├── tuning/entity-shader-budget.ts       budget-only TurboFPS shadowEntityDistance analysis
└── tuning/immersive-seasons-budget.ts   budget-only Immersive Seasons per-tick chunk budget
```

## Verification performed

- `tsc --noEmit` exits 0 (strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`); `npm test` runs 64 fixture tests (`tests/gl_trace.test.ts`, `tests/resolutions.test.ts`, `tests/launchers.test.ts`, `tests/spark_proto.test.ts`, `tests/new_resolutions.test.ts`, `tests/spore_mixin.test.ts`, `tests/mixin_inspector.test.ts`, `tests/world_legitimacy.test.ts`, `tests/forensics_deathbackup.test.ts`, `tests/immersive_seasons_budget.test.ts`, `tests/composition_patterns.test.ts`, `tests/local_overlay.test.ts`) — Stage 7 parser/grouping, dry-run leaves files untouched, apply→revert restores bytes, same-second applies keep distinct backups, revert refuses a tampered file, a mid-run failure leaves earlier actions recorded and revertable, nothing-applicable `--apply` exits 3, stale report refuses the tuning fix, the native spark profile decoder/metrics, the entity-shader-budget / spore-path-throttle planners, Stage 8 world legitimacy, Stage 5 Death Backup 5.0 `data/deathbackup/<player>/*.txt` discovery and newest-timestamp selection (5 tests, added 2026-12-27), and the `immersive-seasons-budget` planner (6 tests, dry-run/apply/revert/refusals/premise classification), `--profile` replacing auto-discovery (2 tests), and `tests/composition_patterns.test.ts` (4 tests: rule suspects with remediation, native-profile suspect matching, javap call-site counting + class-section splitting).
- Run against a frozen snapshot of a crashing instance reproduces: `MixinTransformerError` root cause (outer `MixinTransformerError`, inner `InjectionError`, failing `celestech.mixins.json:LevelRendererMixin` handler `celestech$lunaConDetalle(F)F`, preceding `@ModifyConstant conflict` with `customskyboxes.client.mixins.json:WorldRendererSkyMixin`, trigger mod `nuit`), the static `ModifyConstant floatValue=20` collision at `net.minecraft.client.renderer.LevelRenderer#renderSky` (priority 1000, effective require 1 vs 0, severity `critical`), and the JVM `zgc_generational` check.
- Run against the live instance is read-only and exits 0; the same collision appears under `disabled_potential` when the conflicting jar is present but disabled, and `gl_invalid_operation` spam statistics are reported from `logs/latest.log`.
- Two runs on the same frozen snapshot produce byte-identical `audit-report.json` and `audit-report.md` (compare SHA-256).
- Stage 6 on a frozen snapshot of the 2026-12-24 23:40 log (schema 1.2.0 token set) gave 5 segments (a 7 s pre-Iris `unknown` segment with 0 errors, then 26,418 errors with shaders disabled / 1,607 with `FOOTAGE_1.1.zip` / 25,949 with `MakeUp-UltraFast-9.6b.zip` / 124,671 with shaders disabled again), `any_errors_with_shaders_disabled: true`, 141 jars and 49,636 class files scanned, 8 `glBlitFramebuffer` calls across 5 jars, and 1 depth-mask candidate (`astemirlib_re PostProcessEngine#blitDepth`, mask `GL_DEPTH_BUFFER_BIT (256)`, filter `GL_NEAREST`); the archived-log fallback and directory-shaderpack paths were exercised on synthetic fixtures. On the 2026-12-25 13:06 log (session after the four isolation runs), schema 1.3.0: 3,035 errors in a 58.6 s span (51.8/s), all in the single shaders-disabled segment; the added `copyDepthFrom` / `_glBlitFrameBuffer` tokens yield 16 blit call sites and 7 depth-mask candidates: `astemirlib_re PostProcessEngine#blitDepth` and `LayeredBufferSource#flushIntoSeparateDepth`, `diegesis SceneRenderer#drawOutlines`, `inventory-expanded MatSceneRenderer#softShadows`, `kubejs HighlightRenderer$ShaderChain#clearDepth`, and `spatial-gui WorldEffectRenderer#apply` twice (disabled jar); nested jar-in-jar scanning reports sodium's `RenderTargetMixin` (color-only `glBlitFramebuffer` in its inner mod jar) and lists 10 over-limit nested archives in `nested_jars_skipped`; no javap or scan errors. Two runs on the same frozen snapshot produce byte-identical `audit-report.json` and `audit-report.md`.
- **Live verification (2026-12-25, 16:22–16:52 sessions).** With `gl-forensics-1.0.0.jar` installed, the first `GL_INVALID_OPERATION` id=1282 in `logs/latest.log` produced one `[GL_FORENSICS]` trace: caller `kubejs` `HighlightRenderer$ShaderChain#clearDepth(107)` (stack through `updateDepth → renderAfterLevel → worldRender → dispatchRenderStage`), with `recent_fbo_mutations` showing `anthology PortalStencilTarget.prepareMainTarget` calling `enable_stencil` on fbo 13 (depth 6402 → 36013) and `kubejs` `copy_depth_from` into fbo 8 (stencil=false, 6402) from fbo 13 (stencil=true, 36013). Stage 7 reported 1 trace, `by_caller_mod {kubejs: 1}`, `by_mutator_mod {anthology: 1, celestech: 1, kubejs: 1, turbofps: 1}`; shader pipeline: 6,669 errors (4,117 shaders-off / 2,552 shaders-on).
- **Fix verified live.** After `apply_resolutions.ts --apply` (compat jar + `maxShadowRenderDistance` 15 → 9), the next session logged `depth-stencil-compat: dest fbo=8 1920x991 stencil=false copies depth from stencil source fbo=13 1536x793; enabling stencil on dest before blit` once and **0 `GL_INVALID_OPERATION`** lines across all four segments (menu shader-on 223 s, in-world shaders-off 89 s, in-world shaders-on 44 s); `gl_trace` 0 traces. FPS with MakeUp on: median 34.1 (pre-fix 34.25) — the budget step did not change FPS at this render distance; recorded as a negative result, not a claim.
- `scripts/doctor.ts` exits 0 on a complete machine (`12 ok, 0 missing, 0 warnings — READY`) and exits 1 with `[FAIL]` items when required tools are missing from `PATH` (tested with `javap` absent and with `node` absent); `./setup.sh --check` reports the missing tool and the exact install action without installing anything.
- Stage 7 on a synthetic `[GL_FORENSICS]` fixture (2 distinct traces, one repeated twice, one malformed line, one non-error event) parsed 3 records / 2 traces with `by_caller_mod = {diegesis:1, kubejs:2}`, `by_mutator_mod = {anthology:2, kubejs:3, minecraft:2}`, occurrences 2 for the repeated trace; two runs were byte-identical (`audit-report.json` sha256 `77db3e33…fed2`). On the 2026-12-25 13:36 log (no gl-forensics jar installed yet, 0 `[GL_FORENSICS]` lines) Stage 7 reports 0 records with a note instead of failing.
- `companion-mod/gl-forensics/build.sh` builds `gl-forensics-1.0.0.jar` twice to the same sha256 (`d5aac1ec…c61e`); `javap -v` confirms the `@Mixin`/`@Inject` targets `GlDebug.printDebugLog(IIIIIJJ)V`, `RenderTarget.enableStencil()V`, `RenderTarget.createBuffers(IIZ)V`, `RenderTarget.copyDepthFrom(Lcom/mojang/blaze3d/pipeline/RenderTarget;)V`.
- `fixes-and-resolutions/apply_resolutions.ts` dry-run on a synthetic report (run-5 report + the depth error message) shows both fixes applicable with the exact `iris.properties` diff (`line 8: - maxShadowRenderDistance=15` / `+ maxShadowRenderDistance=9`) and writes nothing; `--apply` on a /tmp copy adds `mods/depth-stencil-compat-1.0.0.jar` (sha256 matches registry) and edits `iris.properties` with a timestamped `.bak` + pre/post SHA-256 in `state.json`; `--revert` restores the byte-identical original (sha256 `391abdcf…8ed2`) and removes the jar. On the unmodified run-5 report (0 GL errors) the compat fix is refused while the tuning fix is applicable. `src/run_audit.ts` has no import from `fixes-and-resolutions/`.
- **Native spark profile (2026-12-25).** `tests/spark_proto.test.ts` (8 tests) covers the protobuf decoder on a synthetic `SamplerData` fixture (metadata, threads, post-order self time, malformed input, `.sparkprofile` auto-discovery, `--profile` outside the instance, JSON coexistence) and, when `iIejGuBWVl.sparkprofile` is present, the recorded profile numbers (45 threads, 133,092 ms thread totals, `tickServer` 58,240, entity tick 39,548, spore pathfinding 5,284, `nglClientWaitSync` 18,620, `NormalHelper#computeFaceNormal` 8,352, `BufferBuilder#addVertex` 3,736). Two audits with `--profile` produce byte-identical `audit-report.json` (sha256 `84c94244…56af`) and `audit-report.md` (sha256 `581d6286…1efd`).
- **New resolvers (2026-12-25).** `tests/new_resolutions.test.ts` (9 tests, `npm test` 29/29 then, 34/34 after the 2026-12-26 crash-fix tests, `tsc --noEmit` exit 0): `entity-shader-budget` dry-run diff 32→16 / 24→12, apply changes only those two numeric keys, revert restores bytes, refusal with fps 75 and no spark trigger, spark trigger (b) with share 9.08 % and no RENDER_FORENSICS, refusal at the budget floor; `spore-path-throttle` apply installs the registry-sha jar and revert removes it, refusal without a spore jar and below the pathfinding threshold. `patches/spore-path-throttle/build.sh` builds twice to sha256 `61409a55…b755`; `javap -v` confirms the mixin targets and descriptors; `setup.sh` builds all three jars.
- **Applied live (2026-12-25 18:14 EST).** `entity-shader-budget` (`turbofps.json` `shadowEntityDistance` 32→16, `shadowBlockEntityDistance` 24→12, backup `turbofps.json.bak.20261225T231454Z`, post sha256 `d20393a3…`), `spore-path-throttle` (`mods/spore-path-throttle-1.0.0.jar`, sha256 `61409a55…`), and `shader-budget-tuning` 9→6 (because `options.txt` renderDistance is now 12; backup `iris.properties.bak.20261225T231454Z`, post `19c85566…`); `depth-blit-stencil-compat` refused (0 GL errors). `state.json.applied` = 5 entries.
- **Measurement caveat.** 301/382 shader-on FRAME windows in the current `logs/latest.log` are exactly 15.0 fps — the TurboFPS `unfocusedFpsValue` (15) cap, i.e. the window was unfocused — so the shader-on median 15 is not a focused-play FPS. The spark trigger (b) is the load-bearing precondition for `entity-shader-budget`. The 60 s test fight must be run with the game window focused; the 44.5 fps baseline was measured with `MakeUp-UltraFast-9.6b.zip`, before the switch to `FOOTAGE_1.1.zip`.
- **Crash found and fixed (2026-12-26).** The 2026-12-26 16:10–16:49 session crashed with `crash-2026-12-26_16.49.17-server.txt`: `MixinApplyError` → `InvalidInjectionException: @ModifyVariable handler before super() invocation must be static` for `sporepaththrottle.mixins.json:ExpPathFinderBudgetMixin`, thrown when `ExpPathFinder` first loaded (Spore `Busser`/`Gargoyl` evolution). `PathNavigationReuseMixin` worked (166 `spore-path-throttle: reusing path` lines). Fix: made `spt$clampVisitedNodes` static (the Mixin rule in `Injector.checkTargetForNode`), rebuilt the jar twice (sha256 `049a5021…7c7e`), re-applied; `tests/spore_mixin.test.ts` checks the static rule + descriptors and `tests/mixin_inspector.test.ts` checks that the Stage 2 inspector now flags such a handler (synthetic jar compiled with javac when the sponge-mixin jar is present); `npm test` 34/34. Not yet confirmed by a game launch.

