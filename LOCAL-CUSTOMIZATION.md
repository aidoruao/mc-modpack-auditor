# Local customization — veteran guide & overlay architecture

`mc-modpack-auditor` is a **local forensic workbench**, not a product locked to one modpack. Everything
under `rules/known_patterns.json`, `fixes-and-resolutions/registry.json` and
`fixes-and-resolutions/patches/` is a **reference implementation** for one 1.21.1 NeoForge instance
(Spore, Immersive Seasons, Spatial GUI, TurboFPS, …). Copy it, gut it, replace it, outperform it on
your own hardware and mod list — that is the intended use. Nothing here is a support contract; the
only fixed points are the invariants at the end of this document.

## The overlay architecture (zero merge conflicts)

Keep your own rules and fixes out of the tracked engine files:

| Path | Tracked? | Purpose |
|---|---|---|
| `local/patterns.json` | **git-ignored** | Your log-spam rules, JVM flag pairs and profiler suspects (overlay on `rules/known_patterns.json`) |
| `local/registry.json` | **git-ignored** | Your fix entries (overlay on `fixes-and-resolutions/registry.json`) |
| `local/patches/` | **git-ignored** | Your own built Mixin jars / local patch sources |
| `local/patterns.example.json`, `local/registry.example.json`, `local/README.md` | tracked | Templates showing the schema |

Because your copy lives in ignored files, `git pull` still brings upstream improvements to the
`.sparkprofile` decoder, the 8 stages and the legitimacy auditor, while your rules and fixes stay put.

How overlays merge (deterministic, base file never modified):

- **Patterns** — `loadRules()` in `src/lib/rules.ts` reads `rules/known_patterns.json`, then
  `local/patterns.json` if present. `log_spam` and `profiler.suspects` entries replace a base entry
  with the same `id` and add new ones (sorted by `id`); `jvm.required_pairs` are appended, unique and
  sorted. `--local <dir>` points at another overlay directory.
- **Registry** — `loadRegistry()` in `fixes-and-resolutions/apply_resolutions.ts` reads
  `registry.json`, then `local/registry.json`. A local `id` replaces the base entry; new ids are
  appended in sorted order. Local entries use the same planners and the same gates as the built-ins
  (`--dry-run`, `.bak.<UTC>`, SHA-256 in `state.json`, `--revert`). `--local-dir <dir>` points
  elsewhere.
- **Generic local planners** (so a cloner needs no TypeScript to add a fix):
  - `kind: "jar-install"` with `jar_source`, `jar_target_name`, `jar_sha256` and optional
    `requires_mods: ["spore", …]` (jar-name prefixes that must be enabled in `mods/`).
  - `kind: "config-tuning"` with `config_edit: { "file": "config/x.json", "key": "maxChunks", "from": 10, "to": 2 }`
    (the simulated edit must parse and change only that key).

## Veteran pointers — how to do it better

### Bytecode & Mixin hygiene

- Inspect third-party jars before writing anything: `javap -v -p -c -classpath <jar> <class>` (or
  unzip and `javap -p -c -classpath . <class>`). Look for the exact descriptor, the loop bounds and the
  constants you intend to hook — do **not** inject into a method you have not disassembled.
- Hard-won trap (the 2026-12-26 crash in this repo): a `@ModifyVariable` / `@Inject` handler targeting
  `<init>` at `HEAD` **must be `static`** — sponge-mixin requires any injector before the `super()`
  delegate call to be static (`InvalidInjectionException: … handler before super() invocation must be
  static`). `src/2_mixin_inspector.ts` now flags that pattern statically; keep the rule.
- Prefer `@Inject` HEAD + `cancellable` + `setReturnValue`, `@Redirect`, or `@ModifyConstant` over
  rewriting a method body. Wrap the handler body in `try { … } catch (Throwable ignored) { /* fall
  through to the original */ }` so an upstream signature change degrades to vanilla behaviour instead
  of a crash. Never return a fabricated value from a failed handler.
- Check `@Inject(method = "name(Desc)Ret;", remap = false)` descriptors against `javap -p` before
  building; a wrong descriptor silently means "never fires" (or fails injection under
  `defaultRequire=1`).
- Build without Gradle: `javac --release 21 -cp <neoforge + minecraft + mixin + mod jars> -d classes …`
  then `jar --create --date=2026-01-01T00:00:00Z --file <name>.jar -C classes .` — deterministic
  bytes, same SHA-256 on every rebuild (see `fixes-and-resolutions/patches/frame-budget-compat/build.sh`).
  Record the jar SHA-256 in the registry entry; the planner verifies it before copying.
- A `@ModifyConstant` matches every constant of that value in the method — confirm with `javap -c`
  that the method has exactly one `6` (or use a selector/ordinal) before you change it.

### Beyond the reference seven mixins

The tracked shims cover one instance's measured causes. Veterans can push further:

- **Replace polling with event-driven state.** A cache that is recomputed on an event (config reload,
  screen change, chunk load) beats a TTL. TTL is only the cheap, fail-open default.
- **Bound collections that grow per session.** `Long2ObjectOpenHashMap` entries that are never evicted
  (e.g. an animation map) cost a lookup per section per frame forever. A timestamp check on the entry,
  or eviction after `ANIMATION_DURATION`, removes the hit without changing behaviour.
- **Call-count or dirty-flag gates instead of wall-clock gates.** A time gate ("skip if < 33 ms")
  silently stops working when one execution takes longer than the interval — the Spatial GUI shim
  learned this the hard way. Gate on a counter or an input-changed flag, with a generous time floor.
- **Sweep the static scanner instead of the whole pack.** `javap` subprocesses cost ~1 min for ~170
  jars. For 400+ jars, write a native constant-pool/instruction reader in TypeScript (or cache the
  `javap` output per jar sha256) and reuse `countJavapInvocations` semantics.
- **Other loaders.** `src/lib/mixin_inspector.ts` is loader-agnostic (it reads `@Mixin` annotations and
  `*.mixins.json`); Fabric/Quilt adapters need only their `fabric.mod.json` mixin list and a different
  launcher-args source for Stage 4's JVM check.
- **Add a Stage 9 sensor** in `src/` as a pure, read-only module: take an instance path, return a
  summary object, add it to `report.ts`/`markdown.ts`, write a deterministic fixture test. Anything
  that needs a shell call goes through `runCommand` with a fixed argv.

### Measurement discipline

- **The unfocused-FPS trap.** TurboFPS caps unfocused windows at `unfocusedFpsValue` (15 fps here).
  Filter those windows before computing medians (fps ≈ 15, frames ≤ 77 in a 5 s span) or you will
  "prove" a 15 fps regression that never happened.
- **Same world, same config, same spot.** Compare profiles from the same save; a flying/chunk-streaming
  window is not steady state (the 20:59 profile read 74.9 ms/tick; the stationary 02:44 profile read
  23.85 ms/tick on the same world).
- **`--thread *` for Spark.** The default ThreadDumper records only the server game thread; a
  server-only profile cannot attribute Render-thread costs (GPU wait, entity rendering, chunk meshing).
- **Record negative results.** If a budget change does not move the metric, say so in the manifest and
  the report — a green exit code and a plausible story are not evidence.
- **A mod's own throttle is not a budget.** Flowing Fluids at SLOW_9 (waterTickDelay 20, lava 48) is a
  re-schedule delay, not a per-tick block cap; the 13,040 ms spread happened at SLOW_9.
- **Read-only `src/`.** The auditor never writes the instance; every mutation is in
  `fixes-and-resolutions/`, gated on `audit-report.json` signatures, dry-run first, `.bak.<UTC>` and
  SHA-256 in `state.json`, revertable LIFO.

## Invariants that stay fixed (whatever you fork)

1. **`src/` is read-only** toward the instance and never imports from `fixes-and-resolutions/`.
2. **Premise protection** — never amputate a feature, lower render distance/simulation distance,
   cut a particle setting, or flip a shader toggle as a shortcut; numeric budgets and fail-open
   bytecode bridges only.
3. **Falsifiable evidence** — every finding names its source (profile SHA-256, log line, bytecode
   descriptor) and every fix names the before/after metric and what would refute it.
4. **Determinism** — sorted traversal, canonical JSON, fixed jar timestamps, no wall-clock in reports.
5. **Epistemic separation** — static bytecode is a lead, only a runtime profile is a measurement.
