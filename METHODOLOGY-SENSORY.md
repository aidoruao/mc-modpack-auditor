# Sensory architecture — how an offline CLI reads a live game

This document answers one question: how does a tool that never injects RPC into the game loop,
never scrapes the screen and never launches Minecraft anyway diagnose live 3D rendering, OpenGL
state and server-tick bottlenecks?

**Short answer.** It does not look at the game. It reads **files**: sensors that already exist
(Spark's sampling profiler, Minecraft's logs, crash reports, configs, NBT saves, JAR bytecode,
a `jcmd` thread dump) plus three small companion sensors that write machine-readable lines to
`logs/latest.log`. A human launches the game and captures a 60 s profile; the tool parses the
bytes, attributes milliseconds to named code, and verifies every hypothesis against a SHA-256-pinned
profile.

Companion documents: `METHODOLOGY-COMPOSITION.md` (the eight multi-mod patterns and the
static-lead / runtime-evidence mental model), `METHODOLOGY-LEGITIMACY.md` (Stage 8 world evidence).

---

## 1. The seven file-mediated channels

| # | Channel | What it captures | Where it lands | How attribution is done |
|---|---|---|---|---|
| 1 | **Spark `.sparkprofile` protobuf** | Sampling profiler: per-thread call tree, self/inclusive ms, tick count, thread totals | `config/spark/*.sparkprofile` (or `--profile <file>`) | `src/lib/spark_proto.ts` decodes Spark's `SamplerData` wire format (post-order `children_refs`; `total = sum(times)`, `self = total − sum(children)`). Node labels are `class#method`; subtrees are grouped (`ImmersiveSeasonsEvents#onWorldTick`, `ServerChunkCache#getChunkBlocking`, `Unsafe#park`, `GL32C#nglClientWaitSync`, `com.Harbinger.Spore.*`, …) and `profiler.suspects` from `rules/known_patterns.json` are matched against every node (Stage 4) |
| 2 | **KubeJS `[RENDER_FORENSICS]`** (client script) | Per 5 s window `FRAME`/`STAGE` records: frames, fps, frame ms, frame ms_max, stage gap ms | `logs/latest.log` (`[RENDER_FORENSICS] {...}` JSON lines) from `kubejs/client_scripts/render_forensics.js` (copy in `companion-mod/render-forensics/`) | Stage 6 parses the lines: medians/p10/p90, shader-on vs shader-off segments, unfocused windows (15.0 fps TurboFPS cap) filtered by fps/frames/span; `after_level` is the frame boundary, each stage gap is attributed to the stage that preceded it |
| 3 | **NeoForge `[GL_FORENSICS]`** (companion Mixin mod) | OpenGL debug errors + last 8 FBO mutations (`enable_stencil`, `create_buffers`, `copy_depth_from`) | `logs/latest.log` from `companion-mod/gl-forensics/` (`gl-forensics-1.0.0.jar`) | Mixin hooks `GlDebug.printDebugLog(IIIIIJJ)V`; a `StackWalker` skips JDK/LWJGL/blaze3d/Mixin/FML frames and resolves the first mod frame to a NeoForge modId via `ModList.get().getModFiles()`; Stage 7 groups by `(id, message, caller_mod)` and pairs the caller with the mutator mods from the ring buffer |
| 4 | **Logs & crash reports** | `MixinTransformerError` / `InjectionError`, `Can't keep up!`, Spark timeouts, `Joined`/`Logout` markers, player commands, LAN sessions | `logs/latest.log`, `logs/*.log.gz`, `crash-reports/` | Stage 1 strips and classifies spam and extracts the first root-cause injection block; Stage 3 detects decoupled Render/Server hangs; Stage 8 scans log signals for world legitimacy |
| 5 | **JVM launch state & thread dump** | Launch args (`-XX:+UseZGC -XX:+ZGenerational`), live threads | `logs/instance_audit.txt`, `minecraftinstance.json`, `--live-dump` (`jps -l` + `jcmd <pid> Thread.print`) | Stage 4 checks required JVM flags against the launch record; `--live-dump` writes the thread dump and Stage 3 summarises Server/Render thread states and top frames |
| 6 | **Configs & saves** | `iris.properties`, `turbofps.json`, `immersive_seasons.json`, `options.txt`, `shaderpacks/`, `level.dat`, `playerdata/*.dat`, `stats/*.json`, `deathbackup` | instance `config/`, `options.txt`, `saves/<world>/` | Stage 6 reads Iris/shader/TurboFPS/options and parses shaderpack zips; Stage 8 decodes gzip NBT (`src/lib/nbt.ts`) for hardcore/allowCommands/GameType/abilities and cross-checks logs; Stage 5 reads stats/death backups |
| 7 | **JAR bytecode** | Mixin configs and handler annotations, render-hook tokens, `Level.setBlock` / `hasChunk` call sites, `java/io/File` metadata calls | `mods/*.jar` | Stage 2 (`javap -v -p`) parses `@Mixin` targets/priority and `@Inject`/`@ModifyConstant`/`@Redirect` selectors and builds collision keys; Stage 6 inflates class files in-process for token search and runs `javap -p -c` on blit classes and on `setBlock`+`hasChunk` classes (`countJavapInvocations`, `splitJavapClassSections`). Static output is flagged **“lead, not a measurement”** |

All seven channels feed `run_audit.ts`, which writes one deterministic pair:
`audit-report.json` (canonical JSON) and `audit-report.md`.

## 2. The closed loop: eight steps

1. **Read what is already on disk** — logs, crash reports, configs, existing `.sparkprofile` files
   (`config/spark`, `spark`, `logs`).
2. **Build a missing sensor when the evidence is too coarse** — the three companion sensors all live
   in this repo and are built without Gradle (`javac --release 21` + deterministic `jar --date=2026-01-01`):
   `companion-mod/gl-forensics/` (GL error owner + FBO ring), `companion-mod/render-forensics/`
   (KubeJS frame/stage windows), and the eight auditor stages in `src/` with their parsers
   (`spark_proto.ts`, `zip.ts`, `nbt.ts`).
3. **Humans capture** — launch the game, load the world, wait past the join ramp, run
   `/spark profiler start --timeout 60 --save-to-file --thread *`, quit. The tool never launches
   Minecraft and never writes the instance in the Information Stage.
4. **Parse and attribute** — run `node src/run_audit.ts --instance <dir> --include-archived
   [--profile <file>] --out <dir>`; read `audit-report.json` / `.md`.
5. **Hypothesise from named evidence** — a finding is a call-stack line with milliseconds on a
   thread, not a guess. Example: `ImmersiveSeasonsEvents#onWorldTick` 5,604 ms with
   `ServerChunkCache#getChunkBlocking` 4,592 ms → `javap` shows the guard checks the centre and
   four diagonals (offsets 82–158), not the four cardinals.
6. **Write a fix in the mutation layer only** — `fixes-and-resolutions/`; each resolver is
   precondition-gated on signatures in `audit-report.json`. Tiers: Level 1 numeric budget →
   Level 2 config alignment → Level 3 bytecode bridge (fail-open Mixin) → Level 4 owner decision.
   `--dry-run` first, then `--apply` with `.bak.<UTC>` and SHA-256 recorded in `state.json`;
   `--revert` is hash-verified and LIFO.
7. **Re-measure and pin** — a new 60 s profile; before/after ms with SHA-256 of the profile in
   `METHODOLOGY-COMPOSITION.md` and the README Evidence chain table. Negative results are recorded
   too (e.g. a shader budget step that did not change fps).
8. **Test the tooling itself** — `tsc --noEmit` exit 0, `npm test` 60 fixture tests, synthetic
   fixtures for protobuf, GL traces, Death Backup discovery, resolution dry-run/apply/revert and
   the static mixin rules.

## 3. Why file mediation prevents hallucination

- **The game already exposes instrumentation surfaces** — Spark's protobuf schema, the JVM's
  `javap`/`jps`/`jcmd`, Minecraft's logs, crash reports, NBT saves, and the mod loader's mod list
  and code-source JARs. No screen scraping, no live RPC into the game loop.
- **Everything is bytes and a deterministic parser.** The agent reads files and runs standard
  CLI tools (`node`, `javap`, `jps`, `jcmd`); it cannot “remember” a frame that was not recorded.
- **Epistemic separation is enforced in the output.** Static bytecode = leads (`bytecode_observations`,
  worded “lead, not a measurement”); runtime profile = measurement (`suspect_findings`, ms per node).
  A static note cannot name a culprit; only a hash-pinned profile can.
- **Canonical, reproducible output.** Sorted traversal, canonical JSON, no wall-clock timestamps in
  the report; a frozen snapshot audited twice is byte-identical, so drift is detectable.
- **Read-only investigation, reversible mutation.** `src/` never imports from
  `fixes-and-resolutions/`; the auditor never writes the instance; every resolver is
  precondition-gated, backed up, SHA-256 recorded and revertable.
- **Fail-open patches.** Level 3 mixins fall back to the original path on any exception and only
  change numeric budgets or add guards; no feature, distance, resolution or shader setting is
  toggled.

## 4. Limits — five things the tool cannot see

1. **Missing thread in a profile.** Spark's default ThreadDumper is the server game thread only
   (e.g. the `20:20:29` profile: 1 thread, `Server thread`); a server-only profile yields no
   Render-thread attribution. Capture with `--thread *` while focused.
2. **Runtime mixin load order.** Static `javap` analysis knows annotation selectors and priorities but
   not the order Mixin applies them at runtime; same-priority ordering is runtime-dependent, which is
   why collisions are reported as candidates.
3. **Branch-dependent bytecode constants.** The straight-line constant heuristic for blit masks gives
   `n/a` for values selected by a branch, register or switch — it does not guess.
4. **Live logs are a moving input.** `logs/latest.log` can grow while it is read; byte-identical
   reproduction needs a frozen snapshot (copy the log/profile, then audit the copy).
5. **The human is the capture device.** The tool cannot launch Minecraft or make the player stand
   still, open a screen or turn shaders on; the sample must be captured in-game by the user.

## 5. One-line summary

The tool did not enter the game. It reads a **file-based sensory apparatus** — Spark protobuf
decoding, a Mixin mod that stack-walks GL errors and resolves mod ownership, a KubeJS frame
telemetry script, log/config/NBT/JAR parsers and `jcmd` thread dumps — and runs a deterministic
**read → attribute → remediate → re-profile → hash-pin** loop, with investigation read-only and
mutation isolated, precondition-gated and revertable.
