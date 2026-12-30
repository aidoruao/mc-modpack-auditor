# companion-ai (Phase 1: cold-start body and hardcore reflexes)

A standalone NeoForge 1.21.1 companion mod, built with `javac --release 21` and
`jar --date=2026-01-01T00:00:00Z` (no Gradle), the same way as `companion-mod/gl-forensics`
and the patches under `fixes-and-resolutions/patches/`.

Phase 1 is the body only: a player-sized `PathfinderMob` with bounded pathfinding, three
hand-written goals (self-preservation, combat, order), a 27-slot inventory, a
vanilla-`PlayerModel` renderer, and a read-only `SpatialSnapshot` sensor that emits one
`[AI_COMPANION]` JSON line per capture. **No network API is called** — `config/companion-ai.json`
is written as a stub (`api_enabled=false`) for the Phase 2 API hook.

## Build

```bash
bash companion-mod/companion-ai/build.sh
# -> build/companion-ai-1.0.0.jar
#    sha256 0e22f18d587ba3ddd17c7b5763346f0531b9b2007c33de240c20815d5b6f58ea (two consecutive builds identical)
```

The build is deterministic: `find src -name '*.java' | sort`, `javac --release 21`, and
`jar --create --date=2026-01-01T00:00:00Z`. Classpath jars are resolved from the instance's
`Install/libraries` (override with `MC_LIBRARIES=/path/to/libraries`).

Not auto-installed: the jar is left in `build/`. To try it in an instance, copy it into
`mods/` by hand (and keep a backup of anything you replace).

## What Phase 1 contains

### Entity — `companionai:companion` (`companionai.entity.CompanionEntity extends PathfinderMob`)

- Hitbox `0.6F x 1.8F`, `MAX_HEALTH 20.0`, `MOVEMENT_SPEED 0.32`, `FOLLOW_RANGE 32.0`,
  `ATTACK_DAMAGE 3.0`, `ARMOR 2.0`. `MobCategory.CREATURE`, persistence required.
- Standard equipment slots (main hand, off hand, head, chest, legs, feet). Items placed in
  the container that fit an empty slot (weapons: sword/axe/trident/mace; any armor; a shield
  to the off hand) are equipped on the next 20-tick pass. Never replaces gear already worn.
- 27-slot `SimpleContainer` exposed by right-click (a 3-row `ChestMenu`), saved/loaded in
  NBT through `addAdditionalSaveData`/`readAdditionalSaveData` (`CompanionOwner`,
  `CompanionOrder`, `CompanionGuardAnchor`, `CompanionInventory` = list of `{Slot, Item}`).
  On death the container contents are dropped (`Containers.dropContents`) rather than
  silently deleted.
- `createNavigation(Level)` returns `BoundedGroundPathNavigation`, which clamps
  `createPathFinder(int)` to `maxVisitedNodes <= 512` (constant `MAX_VISITED_NODES = 512`),
  matching the `spore-path-throttle` node budget. With `FOLLOW_RANGE 32.0` the vanilla
  budget `floor(32 * 16)` is already 512; the override is the hard ceiling.

### Goals (`registerGoals`, priority order)

| Priority | Goal | Trigger / behaviour |
|---|---|---|
| 0 | `HardcoreSelfPreservationGoal` | HP < 10.0 (50%) or danger high (2+ hostiles within 6 blocks, or any hostile within 3). Raises an off-hand `ShieldItem` (`startUsingItem(OFF_HAND)`), eats food from the container (heals by `FoodProperties.nutrition()`, 40-tick cooldown, down to < 75% HP), retreats toward the owner (≤ 48 blocks) or nearest `lategamegolems` ally (within 24 blocks), choosing the candidate farther from the nearest hostile; otherwise steps 6 blocks directly away. |
| 1 | `FloatGoal` | vanilla |
| 2 | `CompanionCombatGoal` | Hostiles (`Monster`/`Enemy`, or namespace `spore`, `born_in_chaos*`, `the_obsessed`) within 16 blocks. Nearest first, `spore` ahead of all others. Skips targets standing in fluid, targets whose column has an overhang (3+ solid blocks 2–6 blocks above the target's feet — the blockcollapse-risk heuristic), and yields while the companion itself is standing in fluid. Uses `doHurtTarget` with the equipped main-hand item, 20-tick attack cooldown, 2.5-block reach. Yields below 50% HP. |
| 3 | `CompanionOrderGoal` | `FOLLOW`: 4–8 block band around the owner; paths past 8, teleports to a standable ring spot (12 candidates, radius 2) beyond 32. `GUARD`: anchored to the block position recorded when the order was given; returns when > 2.5 blocks away. `HOLD`: stops navigation and stays. |
| 6 / 7 | `LookAtPlayerGoal`, `RandomLookAroundGoal` | vanilla idle looking |

All three custom goals override `requiresUpdateEveryTick()` to return `true`. In 1.21.1
`Mob.serverAiStep` calls `GoalSelector.tickRunningGoals(false)` on alternating ticks
(`(tickCount + id) % 2 != 0`), and `tickRunningGoals(false)` only ticks goals whose
`requiresUpdateEveryTick()` is true — without the override every documented cooldown and
repath interval would double (verified with `javap -c` on `Mob.serverAiStep`,
`GoalSelector.tickRunningGoals` and `WrappedGoal`).

### Commands

- `/companion spawn` — spawns a companion at the player, owned by the player, order FOLLOW.
- `/companion order <follow|guard|hold>` — sets the order on the nearest companion within
  64 blocks; `guard` anchors at the companion's current block position.
- `/companion status` — prints the full `SpatialSnapshot` JSON to chat and writes one
  `[AI_COMPANION]` INFO line. (Also: tagging a companion with `companionai.debug` logs the
  snapshot every 20 ticks from `tick()`.)

### Renderer — `companionai.client.CompanionRenderer extends HumanoidMobRenderer`

Vanilla non-slim `PlayerModel`, `HumanoidArmorLayer` (inner/outer `HumanoidArmorModel` from
`ModelLayers.PLAYER_INNER_ARMOR` / `PLAYER_OUTER_ARMOR`), `ItemInHandLayer`,
texture `assets/companionai/textures/entity/companion.png` (64x64 RGBA default skin).

### Config stub — `config/companion-ai.json`

Written on first launch only when absent; never overwritten:

```json
{ "api_enabled": false, "api_url": "http://localhost:11434/v1/chat/completions", "model": "deepseek-chat", "decision_cooldown_ticks": 60 }
```

`CompanionConfig.load()` reads the same flat object back into a `Settings` record
(defaulting each field when missing) for the Phase 2 API hook.

### Spatial snapshot — `companionai.sensor.SpatialSnapshot`

`capture(CompanionEntity)` is throttled to one rebuild every 20 game ticks (cached on the
entity; `capture(entity, true)` forces). `captureAndLog(entity, force)` adds one
`[AI_COMPANION] <json>` line. Everything is read-only: `Level.clip` rays, entity scans,
block-state reads.

JSON (fixed key order, compact):

```
{"self":{"hp":20.0,"max_hp":20.0,"armor":2,"gear":{"mainhand":"minecraft:diamond_sword","offhand":"minecraft:shield","head":"","chest":"","legs":"","feet":""}},
 "owner":{"present":true,"distance":3.12,"hp":20.0,"max_hp":20.0},
 "env":{"biome":"minecraft:plains","light":15,"sky_visible":true,"enclosure":"open"},
 "mods":{"spore":true,"born_in_chaos_v1":true,"the_obsessed":true,"lategamegolems":true,"blockcollapse":true,"cataclysm":true,"majruszsdifficulty":true},
 "rays":[{"dir":"N","dist":16.00}, ... 8 entries ...],
 "nearby":[{"type":"minecraft:zombie","distance":4.21,"threat":true}, ... nearest 16 within 16 blocks ...],
 "grid":[".........", ... 9 rows ...]}
```

- `env`: `light` = `getMaxLocalRawBrightness` (0–15); `sky_visible` = `canSeeSky(pos.above())`;
  `enclosure` = `open` (sees sky), `enclosed` (all 4 blocks above are solid), `sheltered`
  otherwise.
- `mods`: `ModList.get().isLoaded(...)` for the threat/context mod ids in `THREAT_MODS`.
- `rays`: from the eye position, horizontal, 8 compass directions N, NE, E, SE, S, SW, W, NW,
  `ClipContext.Block.COLLIDER`, `ClipContext.Fluid.NONE`, capped at 16.0 blocks; `dist` =
  hit distance or 16.00 when the ray misses.
- `nearby`: living entities other than the companion, within 16 blocks, sorted by distance
  then type then entity id, capped at 16.
- `grid`: 9x9 walkable-plane (feet-level) map centred on the companion. Rows run north to
  south (`z-4 .. z+4`), columns west to east (`x-4 .. x+4`). `#` solid collision, `.`
  passable, `~` fluid, `!` hazard (fire, campfires, magma, cactus, sweet berry, powder snow).

## Verification performed

- `build.sh` twice in a row → byte-identical jar, sha256
  `0e22f18d587ba3ddd17c7b5763346f0531b9b2007c33de240c20815d5b6f58ea` (40,609 bytes).
- Reference check with `javap` against the installed jars: 186 external member
  references across 66 classes were extracted from the compiled bytecode and resolved
  (66/66 classes found, 0 unresolved classes). 185/186 resolved directly or through the
  superclass/interface hierarchy; the 1 remaining is `ListTag.add(Object)Z`, the erased
  `java.util.AbstractCollection.add(E)` in the JDK (`javap -p -s java.util.AbstractCollection`
  → `descriptor: (Ljava/lang/Object;)Z`; `ListTag` extends `CollectionTag` extends
  `AbstractList` extends `AbstractCollection`).
- Key descriptors checked with `javap -p -s` (all OK):
  - `PathNavigation.<init>(Lnet/minecraft/world/entity/Mob;Lnet/minecraft/world/level/Level;)V`
  - `GroundPathNavigation.createPathFinder(I)Lnet/minecraft/world/level/pathfinder/PathFinder;`
  - `PathFinder.<init>(Lnet/minecraft/world/level/pathfinder/NodeEvaluator;I)V`
  - `HumanoidMobRenderer.<init>(Lnet/minecraft/client/renderer/entity/EntityRendererProvider$Context;Lnet/minecraft/client/model/HumanoidModel;F)V`
  - `HumanoidArmorLayer.<init>(Lnet/minecraft/client/renderer/entity/RenderLayerParent;Lnet/minecraft/client/model/HumanoidModel;Lnet/minecraft/client/model/HumanoidModel;Lnet/minecraft/client/resources/model/ModelManager;)V`
  - `ItemInHandLayer.<init>(Lnet/minecraft/client/renderer/entity/RenderLayerParent;Lnet/minecraft/client/renderer/ItemInHandRenderer;)V`
  - `PlayerModel.<init>(Lnet/minecraft/client/model/geom/ModelPart;Z)V`
  - `EntityRendererProvider$Context.bakeLayer(Lnet/minecraft/client/model/geom/ModelLayerLocation;)Lnet/minecraft/client/model/geom/ModelPart;`
  - `ChestMenu.<init>(Lnet/minecraft/world/inventory/MenuType;ILnet/minecraft/world/entity/player/Inventory;Lnet/minecraft/world/Container;I)V`
  - `AttributeSupplier$Builder.add(Lnet/minecraft/core/Holder;D)Lnet/minecraft/world/entity/ai/attributes/AttributeSupplier$Builder;`
  - `EntityAttributeCreationEvent.put(Lnet/minecraft/world/entity/EntityType;Lnet/minecraft/world/entity/ai/attributes/AttributeSupplier;)V`
  - `EntityRenderersEvent$RegisterRenderers.registerEntityRenderer(Lnet/minecraft/world/entity/EntityType;Lnet/minecraft/client/renderer/entity/EntityRendererProvider;)V`
  - `RegisterCommandsEvent.getDispatcher()Lcom/mojang/brigadier/CommandDispatcher;`
  - `DeferredRegister.create(Lnet/minecraft/resources/ResourceKey;Ljava/lang/String;)Lnet/neoforged/neoforge/registries/DeferredRegister;`
  - `DeferredRegister.register(Ljava/lang/String;Ljava/util/function/Supplier;)Lnet/neoforged/neoforge/registries/DeferredHolder;`
- Own compiled descriptors (from `build/companion-ai-1.0.0.jar`):
  - `CompanionEntity extends PathfinderMob`, ctor `(Lnet/minecraft/world/entity/EntityType;Lnet/minecraft/world/level/Level;)V`
  - `createNavigation(Lnet/minecraft/world/level/Level;)Lnet/minecraft/world/entity/ai/navigation/PathNavigation;`
  - `mobInteract(Lnet/minecraft/world/entity/player/Player;Lnet/minecraft/world/InteractionHand;)Lnet/minecraft/world/InteractionResult;`
  - `addAdditionalSaveData(Lnet/minecraft/nbt/CompoundTag;)V` and `readAdditionalSaveData(Lnet/minecraft/nbt/CompoundTag;)V` (public overrides)
  - `BoundedGroundPathNavigation.createPathFinder(I)Lnet/minecraft/world/level/pathfinder/PathFinder;` (bytecode contains `sipush 512`)
  - `CompanionRenderer extends HumanoidMobRenderer<CompanionEntity, PlayerModel<CompanionEntity>>`, ctor `(Lnet/minecraft/client/renderer/entity/EntityRendererProvider$Context;)V`, `getTextureLocation(Lcompanionai/entity/CompanionEntity;)Lnet/minecraft/resources/ResourceLocation;`
  - `SpatialSnapshot.capture(Lcompanionai/entity/CompanionEntity;)Ljava/lang/String;` and `captureAndLog(Lcompanionai/entity/CompanionEntity;Z)Ljava/lang/String;`
  - `CompanionEntities` bytecode: `MobCategory.CREATURE`, `sized(0.6f, 1.8f)`, id `companionai:companion`
- Jar contents: 34 entries (17 class files) incl. `META-INF/neoforge.mods.toml`,
  `assets/companionai/textures/entity/companion.png` (64x64 RGBA, 291 bytes) and
  `assets/companionai/lang/en_us.json` (`entity.companionai.companion` = `Companion`).
- Not run in a live game: the jar is intentionally not installed in `mods/`. In-game
  behaviour (spawn, goals, renderer, snapshot) is unverified until it is loaded in a client.
