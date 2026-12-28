# Multi-mod composition patterns — observations and remediations

When one mod is tested alone, it sees a quiet world: a small heap, few entities, chunks always fully loaded,
CPU time mostly free. In a large pack those conditions stop holding, and code that is correct in isolation
begins to cost milliseconds. This document names eight composition patterns in neutral, observational language,
with the verified measurement behind each one and a remediation that is known to work.

Everything here is read-only forensic material: a finding states what happened in the call stack
(class#method, thread, milliseconds, trigger condition) and the context it happened in (render distance,
active mod count, open screen). It does not judge intent, and none of the remediations removes a feature,
a distance, a resolution or a setting.

See also: `METHODOLOGY-LEGITIMACY.md` (Stage 8 world evidence), `README.md` (the Evidence chain table with the
verified profile sha256 before/after values).

## Mental Model: Static Leads vs. Runtime Evidence

Think of a 164-restaurant inspection. Before service opens, the inspector walks every kitchen and notes
structural observations: a burner placed next to loose paper, a cook who keeps stepping out to check the
alley mailbox mid-recipe, a door propped open onto a stairwell. None of those notes is a fire; most kitchens
with a burner beside paper never burn. The notes say only *this arrangement will cost you if the condition
recurs*. When smoke does appear, the inspector does not re-walk 164 kitchens — they read the one recording
that was running (the `.sparkprofile`), find the exact line that took the time, and match it to the lead that
predicted it.

That is the split in this repo:

- **Static bytecode leads** (Stage 6 `bytecode_observations`, `file_metadata_on_client_class` 44 and
  `setblock_with_sparse_haschunk_guards` 9 on the live pack): read-only class-file observations, worded as
  "lead, not a measurement". They narrow where to look; they never name a culprit.
- **Runtime evidence** (Stage 4 `.sparkprofile` `suspect_findings`, ms per thread/node): the recording that
  says what actually happened. Only this can support a cause.
- **Pairing**: a lead without a profile is a hypothesis; a profile finding without the lead is a number
  without a fix. The Evidence index at the bottom pairs each verified profile sha256 with its patch and its
  before/after numbers — e.g. the "checking the mailbox mid-recipe" lead (a `File#isFile` stat on the render
  thread) was confirmed by the `11.35.17` profile at 404 ms and removed by `ShaderPackStateMemoMixin`
  (536 → 12 ms).

CLI reports (`audit-report.md` / `.json`) carry the telemetry only — no analogy, no blame; this section is
the intuitive model, not a finding.

---

## The eight patterns

### 1. Single-Context Optimization (context-dependent safeguards)

**Observation.** A safeguard or cache is tuned for the single-mod environment it was written in (e.g. a
check that assumes a chunk is loaded, a cache sized for a few entries) and behaves differently when 150+ mods
share the same memory, chunk cache and thread.
**Measured example.** `ImmersiveSeasonsEvents#onWorldTick` (`immersive_seasons`, Spark `12:47:08`): the guard
checks `hasChunk` for the centre and the four diagonal corners but not the four cardinal neighbours; under the
pack's chunk churn a `setBlock` neighbour update on a chunk-edge column then blocked the server thread in
`ServerChunkCache#getChunkBlocking` (4,592 ms of 5,604 ms `onWorldTick`; `Unsafe#park` 3,572 ms).
**Remediation.** Add the missing boundary guard (`hasChunk(cx±1, cz)`, `hasChunk(cx, cz±1)`) before the
block update; re-queue instead of blocking. Verified: 5,604 → 1,452 ms, `getChunkBlocking` 4,592 → 476 ms
(`ImmersiveSeasonsCardinalMixin`, frame-budget-compat v1.6.0).

### 2. Execution-Exceeds-Interval Saturation (time gates that cannot fire)

**Observation.** A time-based throttle (skip if the last run was less than N ms ago) assumes the operation
finishes faster than N. When one execution takes longer than the interval — under a heavy UI screen, a loaded
pack or a slow disk — every call sees "enough time has passed" and the gate never fires.
**Measured example.** `ScreenExtractor#extractIsolatedScreen` (`spatial-gui`, Spark `12:28:58`): one extraction
of an inventory/JEI screen took more than the 33 ms gate, so the screen was re-extracted every frame —
3,080 ms in the 60 s window while a screen was open.
**Remediation.** Gate by call count (extract on every other call) or by a dirty flag set on input/state change,
keeping the cached texture drawn in between, and keep a time-based safety refresh only as a floor.
Verified: 3,080 → 852 ms (`SpatialGuiExtractThrottleMixin`, v1.5.0).

### 3. Isolation-vs-Composition Scaling (cost that only exists in a pack)

**Observation.** A mod's own per-tick or per-frame work is modest, but its call is invoked from a shared
frame/tick loop whose frequency is the same for 5 or 300 mods; at pack scale the aggregate of many small
per-frame operations (animation state machines, tooltip gathering, per-frame particle simulation) becomes the
frame cost, and no single line is large.
**Measured example.** `fireClientTickPost` (Spark `13:06:15`): 7,552 ms spread over Punchy (1,740 —
ten animation state machines), Weather2 (1,776 — particles/weather), AstralRealms (1,040), Jade (648 —
tooltip), DynamicCrosshair (280) and ~15 smaller listeners; the largest is 0.58 ms/frame.
**Remediation.** Prefer event-driven or cached state over per-frame polling where the mod's semantics allow
it; a pack engineer should not throttle per-frame animation blindly because it changes visible behaviour.
No mixin was written for this item; it is recorded as distributed, not as a defect.

### 4. Shared-Budget Contention (one tick, many consumers)

**Observation.** One thread has one budget: 50 ms per server tick, 16.7 ms per 60 fps frame. When several
mods draw from the same budget, each individually acceptable cost adds up; a ~25 ms server tick plus a ~13 ms
event-post plus an 18 ms client tick crosses the deadline without any one of them being a fault.
**Measured example.** `tickServer` 39.2 ms/tick (19.3 TPS) at `13:06:15`: entity tick 24,888 ms
(spread: the_obsessed 932, primal `NearestSpecificBlockSensor` 1,100, lithium sweepers), chunk tick 10,412,
player tick 3,840, level post-tick 3,216 (Immersive Seasons 1,452 + Serene Seasons ~1,150), fluid 200.
**Remediation.** Rank by measured inclusive ms and address the largest item first; avoid stacking many
throttle shims on the same budget without re-measuring. This is a budgeting pattern, not a single code defect.

### 5. Main-Thread Synchronous I/O (filesystem metadata on a hot thread)

**Observation.** A `File#isFile`, `lastModified` or `length` call performs a synchronous filesystem stat
(`WinNTFileSystem#getBooleanAttributes0` on Windows) on the calling thread. Called from a client tick or
render callback it costs microseconds-to-milliseconds per call and scales with pack size once the OS file cache
evicts.
**Measured example.** Hardcore True Darkness `ShaderPackState#getRenderingPath` (Spark `11:35:17`): the
shader path was re-resolved and re-statted every tick — 536 ms/60 s, 404 ms in
`WinNTFileSystem#getBooleanAttributes0`.
**Remediation.** Memoize the derived value with a TTL (or invalidate on a config-change event).
Verified: 536 → 12 ms / 404 → 4 ms (`ShaderPackStateMemoMixin`, v1.2.0).

### 6. Silent Latency Attribution (throttles that hide their own cause)

**Observation.** A mod's own profiler or throttle can show that it *is* slowing itself down while the
underlying cost stays the same: a delay spaces out when work is scheduled, it does not cap how much work
runs. "Auto performance: SLOW_9" reads like a fix but is only a schedule multiplier.
**Measured example.** Flowing Fluids after a large water spread (Spark `12:01:12`): auto-performance stepped
SLOW_2 → SLOW_9 (waterTickDelay 20, lavaNether 24, lava 48, tickDelaySpread 4 — `PerformanceSpeed.apply`
overwrites the config) and `FlowingFluid#tick` still took 13,040 ms in 60 s (tickServer 52.1 ms/tick,
five `Can't keep up!`, max 5,297 ms). A tick delay spaces re-scheduling; it is not a per-tick block budget.
**Remediation.** Cap the number of fluid ticks (or blocks) processed per server tick with a governor when the
profiler shows the burst; do not edit `waterTickDelay` under auto-performance, it is overwritten each cycle.
The burst settled to 200 ms on its own once the spread finished (`13:06:15`).

### 7. Chunk-Border Neighbor Assumptions (guards that miss the cardinal direction)

**Observation.** A block update or lookup guards the chunk it is in (and maybe a few corners) but assumes the
neighbours on the four cardinal sides are loaded. `Level.setBlock` with neighbour updates (`flags 3`) reads
those cardinal neighbours; if one is not at FULL status the server thread blocks in
`ServerChunkCache#getChunkBlocking`.
**Measured example.** Same `ImmersiveSeasonsEvents#onWorldTick` case as pattern 1 — five `hasChunk` calls
(centre + four diagonals), no cardinal checks. `Level.getChunk` was 9,188 ms across 7 nodes in the profile.
**Remediation.** Guard the centre **and** the four cardinals (`x-1,z`, `x+1,z`, `x,z-1`, `x,z+1`) before
calling `setBlock`/`getBlockState`, and re-queue the position when a neighbour is absent.
Verified: `getChunkBlocking` 4,592 → 476 ms.

### 8. Unbounded Burst Execution (cascades with no per-tick ceiling)

**Observation.** A large event (water/lava cascade, mass block update, entity burst) enqueues work whose
count per tick is not bounded; the schedule delay only affects when each item is re-queued, so a big enough
event still produces an unbounded per-tick surge.
**Measured example.** `FlowingFluid#tick` 13,040 ms in one 60 s window; inner cost spread over
`canPassThroughWall` (1,548 self, 18 calls), `ConnectedPlaceSearch#addSurroundingPositions` (3,012 incl),
`getSetPosCache` 688, `NeighborUpdater#executeShapeUpdate` 704, `EventBus#post` 3,312 incl.
**Remediation.** A per-tick budget/governor for the burst (process ≤ N blocks/positions per tick and re-queue
the rest), the same shape as the Immersive Seasons chunk budget (`maxChunksToProcessPerTick` 10 → 2,
`minChunksToProcessPerTick` 1 → 0: 16,768 → 1,452 ms `onWorldTick`).

---

## What the auditor detects automatically

| Pattern | Where | How | Status |
|---|---|---|---|
| 1 / 7 Chunk-border neighbour blocking | `rules/known_patterns.json` → `profiler.suspects` (`chunk_border_get_chunk_blocking`, pattern `getChunkBlocking`); Stage 4 native `.sparkprofile` summary (`immersive_seasons_chunk_blocking_ms`) | profile call-stack observation | active |
| 2 Screen re-extraction | `profiler.suspects` (`screen_extractor_re_extract`, pattern `extractIsolatedScreen`) | profile call-stack observation | active |
| 5 Render-thread filesystem stat | `profiler.suspects` (`render_thread_filesystem_stat`, patterns `WinNTFileSystem#getBooleanAttributes0`, `File#isFile`) + Stage 6 static heuristic (`file_metadata_on_client_class`) | profile + class-file byte scan | active |
| 6 / 8 Fluid burst / tick delay | `profiler.suspects` (`fluid_tick_burst`, patterns `FlowingFluid#tick`, `FFFluidUtils$ConnectedPlaceSearch`) + Stage 4 native metric `flowing_fluids_fluid_tick_ms` | profile observation | active |
| 3 / 4 Shared budget / distributed cost | Stage 4 per-tick and share columns (`tick_server_ms_per_tick`, `entity_tick_share_of_tick_server_pct`), Stage 3 `Can't keep up!` count | profile + log | active |
| 7 Static `setBlock` + sparse `hasChunk` guard | Stage 6 bytecode heuristic (`setblock_with_sparse_haschunk_guards`) | class-file + javap instruction count | active (lead, not a proof) |

Every observation is phrased as evidence + context + a remediation reference; findings are leads for a
profile to confirm, never a verdict on the mod author.

## Evidence index (verified, same world 12A ACTIVE)

| Pattern | Profile sha256 | Before | After | Fix |
|---|---|---:|---:|---|
| 1 / 7 | `dbf6af6a…ead8` (`13.06.15`) | 5,604 ms onWorldTick / 4,592 ms blocking | 1,452 / 476 ms | `ImmersiveSeasonsCardinalMixin` (v1.6.0) |
| 2 | `38ab5c97…c088` (`12.47.08`) | 3,080 ms | 852 ms | `SpatialGuiExtractThrottleMixin` (v1.5.0) |
| 5 | `6a9e8975…2706` (`11.35.17`) | 536 ms / 404 ms stat | 12 ms / 4 ms | `ShaderPackStateMemoMixin` (v1.2.0) |
| 6 / 8 | `4e793134…df50` (`12.01.12`) | 13,040 ms fluid, 52.1 ms/tick | 200 ms, 31–39 ms/tick | observed; governor not written (settled on its own) |
| 3 | `dbf6af6a…ead8` (`13.06.15`) | 7,552 ms `fireClientTickPost` distributed | — | none (recorded) |
