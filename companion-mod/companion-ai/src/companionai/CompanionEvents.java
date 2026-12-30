package companionai;

import companionai.config.CompanionConfig;
import companionai.entity.CompanionEntity;
import java.lang.reflect.Field;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.level.Level;
import net.minecraft.world.entity.ai.goal.GoalSelector;
import net.minecraft.world.entity.ai.goal.target.NearestAttackableTargetGoal;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.common.EventBusSubscriber;
import net.neoforged.neoforge.event.entity.EntityAttributeCreationEvent;
import net.neoforged.neoforge.event.entity.EntityJoinLevelEvent;
import net.neoforged.neoforge.event.tick.ServerTickEvent;

/** Mod-bus handlers for companionai (attributes). */
@EventBusSubscriber(modid = CompanionAiMod.MODID)
public final class CompanionEvents {
    private CompanionEvents() {
    }

    private static Field targetSelectorField;
    private static boolean targetSelectorResolved;

    @SubscribeEvent
    public static void onEntityAttributeCreation(EntityAttributeCreationEvent event) {
        event.put(CompanionEntities.COMPANION.get(), CompanionEntity.createAttributes().build());
    }

    /**
     * Optional targeting parity (config targetable_by_mobs, default false): when enabled, every
     * non-companion Mob gets a NearestAttackableTargetGoal for CompanionEntity. Reflection on
     * Mob.targetSelector is fail-open and runs once per mob; duplicate goals are skipped.
     */
    @SubscribeEvent
    public static void onEntityJoinLevel(EntityJoinLevelEvent event) {
        if (event.getLevel().isClientSide) {
            return;
        }
        if (!(event.getEntity() instanceof Mob mob)) {
            return;
        }
        if (mob instanceof CompanionEntity) {
            return;
        }
        if (!CompanionConfig.cached().targetableByMobs()) {
            return;
        }
        GoalSelector selector = targetSelector(mob);
        if (selector == null) {
            return;
        }
        for (var wrapped : selector.getAvailableGoals()) {
            if (wrapped.getGoal() instanceof CompanionAttackGoal) {
                return;
            }
        }
        selector.addGoal(2, new CompanionAttackGoal(mob));
    }

    private static GoalSelector targetSelector(Mob mob) {
        try {
            if (!targetSelectorResolved) {
                targetSelectorResolved = true;
                targetSelectorField = Mob.class.getDeclaredField("targetSelector");
                targetSelectorField.setAccessible(true);
            }
            if (targetSelectorField == null) {
                return null;
            }
            Object value = targetSelectorField.get(mob);
            return value instanceof GoalSelector selector ? selector : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    /** Marker + predicate goal added to mobs when targetable_by_mobs is true. */
    public static final class CompanionAttackGoal extends NearestAttackableTargetGoal<CompanionEntity> {
        public CompanionAttackGoal(Mob mob) {
            super(mob, CompanionEntity.class, true);
        }
    }

    /** Ticks after death before the companion respawns at its owner (10 s). */
    public static final int RESPAWN_DELAY_TICKS = 200;

    /** Called from CompanionEntity.die; one companion per owner, respawns at the owner. */
    public static void scheduleRespawn(CompanionEntity companion) {
        if (companion.level().isClientSide) {
            return;
        }
        UUID owner = companion.getOwnerUuid();
        if (owner == null) {
            return;
        }
        MinecraftServer server = companion.level().getServer();
        if (server == null) {
            return;
        }
        // Wall-clock due time persisted in SavedData: survives pause/close (the 23:54:12
        // death on 2026-12-29 was lost when the world paused 6 s later).
        String dimension = companion.level().dimension().location().toString();
        PendingRespawns.get(server).schedule(owner, dimension, System.currentTimeMillis() + RESPAWN_DELAY_TICKS * 50L);
        CompanionAiMod.LOGGER.info("companion-ai: companion died; respawn scheduled in {} ticks",
                RESPAWN_DELAY_TICKS);
    }

    private static void tickRespawns(MinecraftServer server) {
        PendingRespawns pending = PendingRespawns.get(server);
        if (pending.isEmpty()) {
            return;
        }
        long now = System.currentTimeMillis();
        for (PendingRespawns.Entry entry : pending.due(now)) {
            ServerPlayer player = server.getPlayerList().getPlayer(entry.owner());
            if (player == null) {
                // Keep the entry: the respawn fires once the owner logs back in.
                continue;
            }
            pending.remove(entry.owner());
            ServerLevel level = server.getLevel(net.minecraft.resources.ResourceKey.create(
                    net.minecraft.core.registries.Registries.DIMENSION,
                    net.minecraft.resources.ResourceLocation.tryParse(entry.dimension())));
            if (level == null) {
                level = player.serverLevel();
            }
            CompanionEntity companion = CompanionEntities.COMPANION.get().create(level);
            if (companion == null) {
                CompanionAiMod.LOGGER.warn("companion-ai: respawn failed: entity type returned null");
                continue;
            }
            // Respawn onto a standable block near the owner, not at the owner's exact feet
            // (owner may be airborne; the 18:47 respawn at y=117.9 fell 3.0 damage to y=112).
            BlockPos spot = findStandable(level, player.blockPosition());
            double spawnX;
            double spawnY;
            double spawnZ;
            if (spot != null) {
                spawnX = spot.getX() + 0.5;
                spawnY = spot.getY();
                spawnZ = spot.getZ() + 0.5;
            } else {
                spawnX = player.getX();
                spawnY = player.getY();
                spawnZ = player.getZ();
            }
            companion.moveTo(spawnX, spawnY, spawnZ, player.getYRot(), 0.0F);
            companion.setOwner(player);
            companion.setOrder(CompanionEntity.Order.FOLLOW);
            companion.setPersistenceRequired();
            companion.giveStartingKit();
            if (level.addFreshEntity(companion)) {
                CompanionAiMod.LOGGER.info("companion-ai: respawned companion at {} {} {} (from saved queue)",
                        String.format(java.util.Locale.ROOT, "%.1f", companion.getX()),
                        String.format(java.util.Locale.ROOT, "%.1f", companion.getY()),
                        String.format(java.util.Locale.ROOT, "%.1f", companion.getZ()));
            } else {
                CompanionAiMod.LOGGER.warn("companion-ai: respawn failed: addFreshEntity returned false");
            }
        }
    }

    /**
     * Nearest standable spot to {@code base}: solid floor below, two air blocks, no fluid.
     * Searches base plus its 4 horizontal neighbours, delta y from +2 down to -3 (same rule
     * as CompanionOrderGoal.findStandable). Returns null when nothing is usable.
     */
    private static BlockPos findStandable(ServerLevel level, BlockPos base) {
        int[][] offsets = {{0, 0}, {1, 0}, {-1, 0}, {0, 1}, {0, -1}};
        for (int[] off : offsets) {
            BlockPos column = base.offset(off[0], 0, off[1]);
            for (int dy = 2; dy >= -3; dy--) {
                BlockPos pos = column.offset(0, dy, 0);
                BlockPos below = pos.below();
                if (!level.getFluidState(pos).isEmpty() || !level.getFluidState(pos.above()).isEmpty()) {
                    continue;
                }
                if (level.getBlockState(pos).isAir()
                        && level.getBlockState(pos.above()).isAir()
                        && level.getBlockState(below).isSolidRender(level, below)) {
                    return pos;
                }
            }
        }
        return null;
    }

    /** On world load: nothing to do explicitly, PendingRespawns is checked every server tick. */
    @SubscribeEvent
    public static void onServerTick(ServerTickEvent.Post event) {
        companionai.command.CompanionCommands.tickDrill(event.getServer());
        tickRespawns(event.getServer());
    }
}
