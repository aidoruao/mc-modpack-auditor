# HANDOFF — mc-modpack-auditor v1.9.0 → v2.0.0 (2026-12-30)

Self-contained next-agent report. Read this first; everything needed to start v2.0.0 is here.

## 1. Repository & environment

| item | value |
|---|---|
| repo root (WSL2) | `/home/idor/mc-modpack-auditor` |
| branch / HEAD | `main` @ `5ae37b72a807c25a7ef6e95fd989149cbb888154` |
| remote | `origin` `https://github.com/aidoruao/mc-modpack-auditor.git` (credential helper `store`) |
| instance (all mods/saves/configs) | `/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26` |
| primary save | `saves/12A ACTIVE` (never test on it) |
| bench save | `saves/12A_BENCH` (clone of 12A ACTIVE, 210 MB, `session.lock` removed; refresh with `scripts/clone_bench_save.sh --force`) |
| libraries / javap classpath | `/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries` (`net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar`, `net/neoforged/neoforge/21.1.268/neoforge-21.1.268-client.jar`) |
| WSL reports | `/home/idor/mc-modpack-auditor/reports` (+ `reports/forensics/`) |
| Windows reports | `/mnt/c/Users/Aidor/OneDrive/Desktop/CODEWHALE REPORTS/codewhale reports 12-27-26 to (to be completed)` |
| next-agent handoff dir | `.../codewhale reports 12-27-26 to (to be completed)/codewhale agent to next codewhale agent reports` |
| build script (frame-budget-compat) | `fixes-and-resolutions/patches/frame-budget-compat/build.sh` |
| deploy | `node fixes-and-resolutions/apply_resolutions.ts --audit-report ./reports/audit-report.json --apply` |
| gates | `npm test` (70 tests), `./verify.sh` (24/24, companion-ai prelaunch gate), `npx tsc --noEmit` |
| audit | `node src/run_audit.ts --instance "<instance>" --profile "<profile>" --out ./reports` |

## 2. Deployed v1.9.0 architecture (frame-budget-compat)

Jar: `fixes-and-resolutions/patches/frame-budget-compat/build/frame-budget-compat-1.0.0.jar` (in `mods/`, sha-verified)
**sha256 `befb1c5fe870d770fa73a2429401eafa27cd183b0ea243857371e1a941fe12ef`**, `version="1.9.0"`.
Registry: `fixes-and-resolutions/registry.json` → `frame-budget-compat.jar_sha256` matches. `state.json` applied 25. Backup of previous: `mods/frame-budget-compat-1.0.0.jar.bak.20261230T192014Z` (v1.8.0 `beb8d408…`).
`config/flowing_fluids.json` untouched (sha256 `233a76825e4d0fec2b6e65dd3e962031b247ee78cc6053e2b0eb4c15e3e5beac`).

### v1.9.0 source paths (`fixes-and-resolutions/patches/frame-budget-compat/src/framebudgetcompat/`)

- `section/MetaClassifier.java` — pure classify of a `BlockState` via `EmptyBlockGetter.INSTANCE` + `BlockPos.ZERO`. Bit layout (short per cell):
  - bit0 `FULL_SOLID` (0x1): `Block.isShapeFullBlock(getCollisionShape(EMPTY, ZERO))` and `isSolidRender(EMPTY, ZERO)` == full
  - bit1 `COLLISION` (0x2): collision shape non-empty
  - bit2 `LIQUID` (0x4): `getFluidState()` non-empty
  - bits3–6 light emission (0x78, `(light & 0xF) << 3`): `BlockState.getLightEmission()` — **deprecated in 1.21.1 but the only accessor** (`@SuppressWarnings("deprecation")` + reason in javadoc)
  - bit7 `FALLBACK` (0x80): `hasBlockEntity()` OR non-full non-empty shape OR `isSolidRender != full`
- `section/FbcSectionMeta.java` — interface (`short[] fbc$meta()`, `void fbc$invalidate()`), implemented by the mixin on `LevelChunkSection`.
- `mixin/LevelChunkSectionMetaMixin.java` (`@Mixin(LevelChunkSection.class) implements FbcSectionMeta`, common): `@Unique volatile short[] fbc$meta` (lazy 4096 cells = 8 KiB; **null for `hasOnlyAir()` sections**), `@Unique volatile long[] fbc$solidBits` (64-long bitmask), `fbc$built`, `fbc$building`. `fbc$meta()` builds once from `getBlockState(x,y,z)` then submits a `FbcWorkerPool` job for the solid bits; `@Inject` at RETURN of `setBlockState(IIILnet/minecraft/world/level/block/state/BlockState;)Lnet/minecraft/world/level/block/state/BlockState;` rewrites one cell `(y<<8)|(z<<4)|x`; `fbc$invalidate()` resets.
- `section/FbcWorkerPool.java` — `WORKERS = Math.max(2, Runtime.getRuntime().availableProcessors() - 4)` daemon threads `fbc-worker-N`; one `AtomicReference<Runnable>` single-slot conflating queue per lane; loop `getAndSet(null)` else `LockSupport.parkNanos(1_000_000L)`; `AtomicBoolean STARTED`; per-task `catch (Throwable)`; **no `synchronized`, no `Future.get`, no Level, no LWJGL/GL**.
- `mixin/TurboCullingMetaSolidMixin.java` (client): `@Redirect` on `BlockState.isSolidRender(BlockGetter, BlockPos)` inside `TurboCulling#rayClear(ClientLevel, DDDDDD)Z` — `hasChunk` → `getChunk` → `getSection((y>>4) - (getMinBuildHeight()>>4))` → `FbcSectionMeta.fbc$meta()` → bit0 when cell not bit7 FALLBACK; all-air → false; fallback / missing chunk / Throwable → original call.
- `framebudgetcompat.mixins.json` — client (16): ChunkAnimatorEmptyFastPath, SpatialGuiExtractThrottle, TurboCullingRecheck, WhisperingSpiritsThrottle, ShaderPackStateMemo, SpookyDoorLightMemo, ImmersiveSeasonsCardinal, ClientEntityTickCadence, BetterBreakingTickCadence, AstralFxTickCadence, AdpotherSmogCadence, Weather2TickCadence, VetturaDynamicLightsGridCadence, SporeParticleTickCadence, BloodParticleTickCadence, TurboCullingMetaSolid. Common (7): FlowingFluidsSearchCap, FluidTickGovernor (budget 4 ms), ItemTickCadence (1-in-4), XpOrbTickCadence (1-in-4), InfiniteBiomeRefillGate, GoalSelectorTickCadence (1-in-2, all mobs), LevelChunkSectionMeta.
- `META-INF/neoforge.mods.toml` — `version="1.9.0"`, description items (1)–(14).

### Other deployed v1.6.x–v1.8.0 building blocks (same folder, all still active)

FluidTickGovernorMixin `FBC_FLUID_BUDGET_NANOS = 4_000_000L` (4 ms); GoalSelectorTickCadenceMixin 1-in-2 (`fbc$gsCalls`); ItemTickCadenceMixin/ XpOrbTickCadenceMixin 1-in-4 on `tickCount` phase (age/pickupDelay compensated; `@Shadow` age/pickupDelay only — **never @Shadow Entity.tickCount**, crash 04:50); ClientEntityTickCadenceMixin >32 blocks 1-in-4; BetterBreaking EffectManager.tick 1-in-3; AstralFx/AstralRealms ElementSpellRenderer.clientTick 1-in-2; AdpotherSmog 1-in-2; Weather2 ClientTickHandler.tick 1-in-2; Vettura OccupancyGrid.update 1-in-2; TurboCullingRecheckMixin 6→12 recheck + `MAX_CHECKS_PER_FRAME 150→48`; SporeParticle/BloodParticle tick 1-in-2; InfiniteBiomeRefillGateMixin (ocean-only, sea-level-only, RETURN inject on FFFluidUtils.matchInfiniteBiomes / isWithinInfiniteBiomeHeights); FlowingFluidsSearchCapMixin (seen >= 64 at tryAdd HEAD).

### Mixin/pre-launch gotchas learned the hard way

- `@Shadow` resolves only fields declared in the target class (no refMap): `tickCount` lives on `Entity` → read via `((Entity)(Object)this).tickCount`, not `@Shadow`.
- After any `--apply`, run `npm test`, `./verify.sh`, `npx tsc --noEmit`; on launch check `latest.log` `Frame Budget Compat <ver>` and debug.log `Mixing <Mixin> from framebudgetcompat.mixins.json into <Target>`, plus 0 `Mixin apply for mod framebudgetcompat failed`.
- Rollback: copy `mods/frame-budget-compat-1.0.0.jar.bak.<stamp>` back to `frame-budget-compat-1.0.0.jar` (do not rely on `--revert` for one-step rollback).

## 3. v1.9.0 `12A_BENCH` telemetry & forensics baseline

Profile: `reports/forensics/profile-2026-12-30_14.38.08.sparkprofile` (9,219,593 B, sha256 `81c5a65aea77f4faecf3b1cb59107e10f269a989f8e4bddf3e21b1588fc6d952`, 1,031 ticks / 60 s, uploaded as spark.lucko.me/z1UmEzgre4; raw from spark-usercontent.lucko.me/z1UmEzgre4). Joined 14:36:13 on 12A_BENCH. v1.9.0 loaded clean; `TurboCulling#redirect$…$fbc$metaSolid` 32 ms incl / 24 self per 60 s = **0.03 ms/frame**; `MetaClassifier#classify` **4 ms one-time**.

Render thread (ms/frame): `runTick` **58.18** (v1.8.0 61.02); `Minecraft#tick` **20.05** (v1.8.0 25.66) — `fireClientTickPost` 6.20 (punchy 1.54, astral 0.75, betterbreaking 0.03), `ParticleEngine#tick` **1.85** (v1.8.0 3.51), `animateTick` 3.33 (adpother Smog 1.28, getBiome 1.26), `tickEntities` 6.33 (tickNonPassenger 5.42), `fireClientTickPre` 0.86; `GameRenderer#render` **35.15** (v1.8.0 32.37) → renderLevel 30.18 → LevelRenderer 25.40: `dispatchRenderStage` **7.91** (celestech `CampoEstelar#dibujar` **2.37**, punchy in-stage **1.21**, realisticdeath Iris endBatch **1.09**, vettura DynamicLights 1.08, jade 0.42), Sodium setupTerrain 4.23, terrain layers 3.20, holdFrozenFrame/renderEntity 1.95, particles render 1.56, block entities 1.07, TurboCulling shouldRender 1.06 (shouldCullEntity 0.83, rayClear self 0.31), spookydoors 0.50, sky 0.32; hand 2.16; hudBatching 4.25; runAllTasks 1.27; updateDisplay 0.94.

RENDER_FORENSICS (24 FRAME records): min 0.3 (join), **median 24.1**, max 123.0; 13–18 early, 20–28 mid, **36.1** at 14:38:17, 78.8 at 14:38:26. (v1.8.0 run median was 16.4.)

Server thread (ms/tick): `tickServer` **57.51** (v1.8.0 60.18); `EntityTickList#forEach` 31.64; Spore subtree 14.13 (Infected#aiStep 4.83, Busser 1.02, Mound 0.91, HandlerEvents TickEvents 0.84, Specter 0.74); `GoalSelector#tick` sum 6.74 (1-in-2 in effect); `tickFluid` 5.66 (FlowingFluid 4.31, budget 4 ms); `ServerChunkCache#tick` 8.58 (tickChunks 7.24, spawnForChunk 2.43); `fireLevelTickPost` 3.39; ServerPlayer#doTick 3.51; `ServerConnectionListener#tick` 3.55; tickBlockEntities 0.68.

Audit: `reports/audit-report.md` sha256 `ad604c44b2a9f6795775a979c2ce43df4ae1d4f944b74520246ee39830de8b66`, `reports/audit-report.json` sha256 `827c87c845a97b2273d4b440075f4e94426cd51e80e820f5188aac898894e567`. Windows session folder copy synced; previous pairs kept as `audit-report.20261228T1559`, `…29T1703`, `…30T0326`, `…30T0348`, `…30T0500`, `…30T0604`, `…30T0639` (same for .json).

Forensic docs in `reports/forensics/` (and mirrored to Windows `forensics/`): `information-stage-20261230-fluid-items.md`, `information-stage-20261230-client-spore.md`, `phase2-audit-20261230-v180-spec.md`, `post-v170-audit-20261230_0604.md`, `v190-dirty-on-write-section-cache-spec.md`, `v190-gates-20261230.md`, `water-baseline-20261230T0355Z.json`, profiles `profile-2026-12-30_05.00.44`, `_06.04.00`, `_06.39.05`, `_14.38.08` (.sparkprofile).

Narrative log: `HANDOFF.md` §1–§81 (read §63–§81 for the November→December frame-budget-compat work; §78–§81 are v1.9.0).

## 4. Hard constraints (non-negotiable)

- Zero reduction of renderDistance, simulationDistance, entity distance, particles or any mod feature; configs `flowing_fluids.json` / `turbofps.json` / `options.txt` untouched.
- Every mixin: bytecode-verified target + descriptor, `catch (Throwable)` fail-open, `@Inject`/`@Redirect`/`@ModifyConstant` with `remap = false` where targeting mod classes.
- No live `Level`/`Entity`/`BlockState` reference and no GL call off the render/server thread; `FbcWorkerPool` only runs pure `long[]`/`short[]` jobs; result published via `volatile`.
- Never `@Shadow` a field not declared in the target class.
- Tests encode the invariant (see `tests/frame_budget_compat.test.ts`, 9 tests, 70 total `npm test`).
- Save-safety: benchmark on `12A_BENCH` only; never write into `12A ACTIVE`.
- Append-only: never `--revert` in bulk; per-file `.bak.<UTC>` backups; `registry.json` sha must equal the built jar.

## 5. Immediate v2.0.0 execution plan (no re-discovery needed)

1. **celestech `CampoEstelar#dibujar` (2.37 ms/frame night star dome).** JAR `mods/celestech-0.1.14-alpha-1.21.1-neoforge.jar`, class `com.crist.celestech.cliente.cielo.CampoEstelar` (method `dibujar`, caller `DibujoCielo#sprites`). javap: `javap -p -c -classpath <jar> com.crist.celestech.cliente.cielo.CampoEstelar` — check whether the star positions are fixed constants generated per frame; if so, build a cached `VertexBuffer`/`BufferBuilder` once the first frame (or on the `FbcWorkerPool` from a primitive float[] of star positions) and only apply the rotation matrix + draw per frame. Observer hook: `RenderLevelStageEvent` (celestech registers `dibujar` on the stage bus).
2. **Spore A* (`WalkNodeEvaluator#getNeighbors`, `getPathType*`, `checkNeighbourBlocks`).** JAR `mods/spore_1.21.1_2.2.0j_neo.jar`; `CustomMeleeAttackGoal#canUse` has a vanilla 20-tick guard (`lastCanUseCheck`, `ldc2_w 20l`) and calls `PathNavigation#createPath(Entity,int)`. Route `PathfindingContext#getBlockState` / `WalkNodeEvaluator#getPathTypeStatic` reads through `FbcSectionMeta` (bit1 collision, bit2 liquid, bit7 fallback → live call) for non-fallback cells; only then consider offloading neighbour evaluation to `FbcWorkerPool` with a primitive node buffer. Target: `tickServer` 57.51 → below 50.0 (20.0 TPS). Spore subtree = 14.13 ms/tick; whole GoalSelector 6.74 ms/tick.
3. **Extract the top CPU sub-methods in `GameRenderer#render` (35.15 ms) outside `dispatchRenderStage` (7.91 ms)** from `profile-2026-12-30_14.38.08.sparkprofile` and write them to a `v2.1.0` queue file: expected candidates Sodium setupTerrain 4.23, terrain layers 3.20, hudBatching 4.25, hand 2.16, holdFrozenFrame 1.95, particles render 1.56, Vettura light grid (DynamicLights 1.08 → OccupancyGrid 0.99).
4. **Build v2.0.0**, bump `version="2.0.0"` in `META-INF/neoforge.mods.toml`, registry sha, tests, `npm test` / `./verify.sh` / `npx tsc --noEmit`, `apply_resolutions --apply`, deploy log to Windows reports, and the launch instructions:
   - Launch the `12A_BENCH` world (night time for the star dome), window **focused**
   - `/spark profiler start --timeout 60 --save-to-file --thread *` then `/spark profiler stop`
   - verify `Frame Budget Compat 2.0.0` in `latest.log`, `Mixing …` lines in `debug.log`, 0 `Mixin apply … failed`
   - copy the new `.sparkprofile` to `reports/forensics/`, rerun `node src/run_audit.ts --instance "<instance>" --profile <new> --out ./reports`, compare against §3 numbers.

## 6. Known-unknowns / risks for v2.0.0

- `CampoEstelar` may use per-frame trigonometry (celestech `StrictMath#acos` was 1,032 ms in the 02:43 profile) — check before assuming static geometry.
- `WalkNodeEvaluator` is vanilla; redirecting `PathfindingContext#getBlockState` affects all mobs — must be fail-open and bit7-correct (fallback → live call) or mobs walk through fences/slabs.
- `FbcSectionMeta.fbc$meta()` builds lazily on the render thread (4096 classify calls; measured 4 ms total so far) — fine, but do not call it from a worker.
- `state.json` is append-only; the next apply appends a new `frame-budget-compat` entry (currently 25).
