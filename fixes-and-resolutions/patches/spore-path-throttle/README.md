# spore-path-throttle (1.0.0)

Reversible Mixin patch for Spore (`com.Harbinger.Spore`, NeoForge 1.21.1). It reduces the cost of
Spore entity pathfinding measured in the 2026-12-25 Spark profile: inside the Spore entity-tick subtree
the `net.minecraft.world.level.pathfinder` package accounts for 5,284 ms self-time (13.36 % of the
entity-tick subtree), `PathfindingContext#getBlockState` 1,664 ms, `WalkNodeEvaluator#checkNeighbourBlocks`
1,444 ms self (4,224 ms inclusive).

## Behaviour

1. **Path reuse — `PathNavigationReuseMixin`**, `@Inject` at HEAD of
   `PathNavigation.createPath(Set<BlockPos>, int, boolean, int, float)`
   (descriptor verified with javap on `client-1.21.1-20240808.144430-srg.jar`:
   `createPath(Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;`).
   When the navigation's `mob` is in `com.Harbinger.Spore.*`, the held path is not done, the path was
   installed fewer than 10 navigation ticks ago, and any requested target block position is within
   2.0 blocks (`distSqr <= 4.0`) of the path's target (`path.getTarget()`), the current path is
   returned (`cir.setReturnValue`) instead of running a full pathfinder sweep. The age stamp is set at
   HEAD of `moveTo(Path, double)` (`moveTo(Lnet/minecraft/world/level/pathfinder/Path;D)Z`) when the
   path will be assigned (`current == null || !newPath.sameAs(current)`). Any `Throwable` fails open
   (vanilla `createPath` runs). Vanilla already reuses the path on an exact `targetPos` match; this
   extends the reuse window to a 2-block drift with a 10-tick age bound.
2. **Visited-node budget — `ExpPathFinderBudgetMixin`**, `@ModifyVariable` on the
   `com.Harbinger.Spore.Sentities.AI.NeuralProcessing.Experimental.ExpPathFinder(NodeEvaluator, int)`
   constructor (`argsOnly = true`, ordinal 0, **static handler** — Mixin rejects a non-static
   handler before the `super()` call with `handler before super() invocation must be static`,
   which crashed the game on 2026-12-26; see `../../MANIFEST.md` incident): clamps the
   `maxVisitedNodes` argument to at most 512.
   `PathNavigation` constructs its `PathFinder` with `floor(followRange * 16)`; vanilla follow range 32
   gives 512, Spore follow ranges go up to 128 (2048). The first clamp logs
   `spore-path-throttle: clamping ExpPathFinder maxVisitedNodes X -> 512`.

Nothing else changes: aggro ranges, attack goals, spawn/despawn caps, `EyeLayer` / `CustomArmorLayer`,
`SHADOW_CASTING`, `spore-common.toml` and the PathFinder itself are untouched.

## Files

- `src/sporepaththrottle/SporePathThrottleMod.java` — `@Mod("sporepaththrottle")`
- `src/sporepaththrottle/mixin/PathNavigationReuseMixin.java` — the reuse rule
- `src/sporepaththrottle/mixin/ExpPathFinderBudgetMixin.java` — the budget clamp
- `src/sporepaththrottle.mixins.json` — `mixins` list (common; derives from the client-srg jar, runs both sides)
- `src/META-INF/neoforge.mods.toml` — mod metadata, `spore` optional dependency, `[[mixins]] config=...`
- `build.sh` — `javac --release 21` + `jar --date=2026-01-01T00:00:00Z`; prints the jar SHA-256
- `build/spore-path-throttle-1.0.0.jar` — built artifact, SHA-256 `049a5021…7c7e` pinned in `../../registry.json`

## Install / revert

Use `node fixes-and-resolutions/apply_resolutions.ts --audit-report <report> --apply` (backs up,
verifies, records SHA-256 in `state.json`) and `--revert` to remove it. Preconditions: a `spore*.jar`
enabled in `mods/`, and the report's spark profile summary shows Spore pathfinding self-time
> 10 % of entity tick time or > 3,000 ms.

## Verification

- `javap -v` on the built classes shows `@Mixin(PathNavigation)`, the `@Shadow` fields (`mob`, `path`, `tick`), the `@Unique` fields, the `@Inject` descriptors
  `createPath(Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;` and
  `moveTo(Lnet/minecraft/world/level/pathfinder/Path;D)Z`, and the
  `@ModifyVariable(method="<init>", argsOnly=true, ordinal=0)` on the Spore `ExpPathFinder` target class.
- Two builds give the same SHA-256 (`049a50217f7cf26b99c4bd4869091fd4b12995a7b153b3f0e81c65ff73947c7e`).
- **Not yet run in-game** (see `../../MANIFEST.md` gaps): startup Mixin application, the throttling log
  line and the FPS/pathfinding effect require a game launch + a focused 60 s test fight. After launching,
  look for `spore-path-throttle: reusing path` / `spore-path-throttle: clamping ExpPathFinder` in
  `logs/latest.log`; absence of both means the throttle never fired.
