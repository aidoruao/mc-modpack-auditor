package companionai.sensor;

import companionai.CompanionAiMod;
import companionai.entity.CompanionEntity;
import companionai.entity.ThreatClassifier;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import net.minecraft.core.BlockPos;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.material.FluidState;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;
import net.neoforged.fml.ModList;

/**
 * Read-only spatial sensory snapshot for the companion (Phase 1 sensor; the Phase 2 API
 * hook will consume the same JSON).
 *
 * <p>{@link #capture(CompanionEntity, boolean)} is throttled to one rebuild every
 * {@value #THROTTLE_TICKS} game ticks (cache stored on the entity; read-only with respect to
 * the world). {@link #captureAndLog(CompanionEntity, boolean)} additionally writes one
 * {@code [AI_COMPANION]} line to the companionai logger.
 *
 * <p>JSON shape (fixed key order, compact):
 * <pre>
 * {"self":{"hp":..,"max_hp":..,"armor":..,"gear":{"mainhand":"..","offhand":"..","head":"..","chest":"..","legs":"..","feet":".."}},
 *  "owner":{"present":..,"distance":..,"hp":..,"max_hp":..},
 *  "env":{"biome":"..","light":0..15,"sky_visible":..,"enclosure":"open|sheltered|enclosed"},
 *  "mods":{"spore":..,"born_in_chaos_v1":..,"the_obsessed":..,"lategamegolems":..,"blockcollapse":..,"cataclysm":..,"majruszsdifficulty":..},
 *  "rays":[{"dir":"N","dist":..}, ... 8 horizontal rays, capped at 16.0 blocks ...],
 *  "nearby":[{"type":"..","distance":..,"threat":..}, ... nearest 16 living entities within 16 blocks ...],
 *  "grid":[".........", ... 9 rows north->south, 9 chars west->east ...]}
 * </pre>
 * Grid characters: '#' solid collision, '.' passable, '~' fluid, '!' hazard (fire/campfire/
 * magma/cactus/sweet berry/powder snow). Ray order: N, NE, E, SE, S, SW, W, NW.
 */
public final class SpatialSnapshot {
    public static final int THROTTLE_TICKS = 20;
    public static final int RAY_COUNT = 8;
    public static final double RAY_LENGTH = 16.0;
    public static final int GRID_RADIUS = 4;
    public static final double NEARBY_RADIUS = 16.0;
    public static final int MAX_NEARBY = 16;
    public static final String LOG_PREFIX = "[AI_COMPANION]";
    public static final String[] THREAT_MODS = companionai.compat.ModCompat.SNAPSHOT_MODS;
    private static final String[] RAY_NAMES = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"};
    private static final double DIAG = 0.7071067811865476;
    private static final double[][] RAY_DIRS = {
        {0.0, -1.0}, {DIAG, -DIAG}, {1.0, 0.0}, {DIAG, DIAG},
        {0.0, 1.0}, {-DIAG, DIAG}, {-1.0, 0.0}, {-DIAG, -DIAG}
    };

    private SpatialSnapshot() {
    }

    /** Throttled snapshot (rebuilds at most once every 20 game ticks unless forced). */
    public static String capture(CompanionEntity companion) {
        return capture(companion, false);
    }

    public static String capture(CompanionEntity companion, boolean force) {
        long now = companion.level().getGameTime();
        String cached = companion.getCachedSnapshot();
        if (!force
                && cached != null
                && companion.getCachedSnapshotTick() != Long.MIN_VALUE
                && now - companion.getCachedSnapshotTick() < THROTTLE_TICKS) {
            return cached;
        }
        String json = build(companion);
        companion.setCachedSnapshot(json, now);
        return json;
    }

    /** Captures (throttled or forced) and writes one [AI_COMPANION] log line. */
    public static String captureAndLog(CompanionEntity companion, boolean force) {
        String json = capture(companion, force);
        CompanionAiMod.LOGGER.info("{} {}", LOG_PREFIX, json);
        return json;
    }

    private static String build(CompanionEntity companion) {
        Level level = companion.level();
        StringBuilder sb = new StringBuilder(1024);
        sb.append('{');
        appendSelf(sb, companion);
        sb.append(',');
        appendOwner(sb, companion);
        sb.append(',');
        appendEnv(sb, companion, level);
        sb.append(',');
        appendMods(sb);
        sb.append(',');
        appendRays(sb, companion, level);
        sb.append(',');
        appendNearby(sb, companion, level);
        sb.append(',');
        appendGrid(sb, companion, level);
        sb.append(',');
        appendGoals(sb, companion);
        sb.append('}');
        return sb.toString();
    }

    private static void appendSelf(StringBuilder sb, CompanionEntity companion) {
        sb.append("\"self\":{\"hp\":").append(fmt1(companion.getHealth()))
                .append(",\"max_hp\":").append(fmt1(companion.getMaxHealth()))
                .append(",\"armor\":").append(companion.getArmorValue())
                .append(",\"gear\":{\"mainhand\":").append(q(itemId(companion.getMainHandItem())))
                .append(",\"offhand\":").append(q(itemId(companion.getOffhandItem())))
                .append(",\"head\":").append(q(itemId(companion.getItemBySlot(EquipmentSlot.HEAD))))
                .append(",\"chest\":").append(q(itemId(companion.getItemBySlot(EquipmentSlot.CHEST))))
                .append(",\"legs\":").append(q(itemId(companion.getItemBySlot(EquipmentSlot.LEGS))))
                .append(",\"feet\":").append(q(itemId(companion.getItemBySlot(EquipmentSlot.FEET))))
                .append("}}")
                .append(",\"needs\":{\"hunger\":").append(fmt1(companion.getHunger()))
                .append(",\"saturation\":").append(fmt1(companion.getSaturation()))
                .append(",\"hydration\":").append(fmt1(companion.getHydration()))
                .append(",\"body_temp\":").append(fmt1(companion.getBodyTemp()))
                .append('}');
    }

    private static void appendOwner(StringBuilder sb, CompanionEntity companion) {
        Player owner = companion.getOwnerPlayer();
        sb.append("\"owner\":{\"present\":").append(owner != null);
        if (owner == null) {
            sb.append(",\"distance\":-1.0,\"hp\":0.0,\"max_hp\":0.0}");
            return;
        }
        sb.append(",\"distance\":").append(fmt2(Math.sqrt(companion.distanceToSqr(owner))))
                .append(",\"hp\":").append(fmt1(owner.getHealth()))
                .append(",\"max_hp\":").append(fmt1(owner.getMaxHealth()))
                .append('}');
    }

    private static void appendEnv(StringBuilder sb, CompanionEntity companion, Level level) {
        BlockPos pos = companion.blockPosition();
        String biome = level.getBiome(pos)
                .unwrapKey()
                .map(key -> key.location().toString())
                .orElse("unknown");
        int light = level.getMaxLocalRawBrightness(pos);
        boolean skyVisible = level.canSeeSky(pos.above());
        sb.append("\"env\":{\"biome\":").append(q(biome))
                .append(",\"light\":").append(light)
                .append(",\"sky_visible\":").append(skyVisible)
                .append(",\"enclosure\":").append(q(classifyEnclosure(level, pos, skyVisible)))
                .append('}');
    }

    private static String classifyEnclosure(Level level, BlockPos pos, boolean skyVisible) {
        if (skyVisible) {
            return "open";
        }
        int solid = 0;
        for (int dy = 1; dy <= 4; dy++) {
            BlockPos above = pos.above(dy);
            if (!level.getBlockState(above).getCollisionShape(level, above).isEmpty()) {
                solid++;
            }
        }
        return solid >= 4 ? "enclosed" : "sheltered";
    }

    private static void appendMods(StringBuilder sb) {
        sb.append("\"mods\":{");
        for (int i = 0; i < THREAT_MODS.length; i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('"').append(THREAT_MODS[i]).append("\":").append(ModList.get().isLoaded(THREAT_MODS[i]));
        }
        sb.append('}');
    }

    private static void appendRays(StringBuilder sb, CompanionEntity companion, Level level) {
        Vec3 from = companion.getEyePosition();
        sb.append("\"rays\":[");
        for (int i = 0; i < RAY_COUNT; i++) {
            if (i > 0) {
                sb.append(',');
            }
            Vec3 to = from.add(RAY_DIRS[i][0] * RAY_LENGTH, 0.0, RAY_DIRS[i][1] * RAY_LENGTH);
            BlockHitResult hit = level.clip(
                    new ClipContext(from, to, ClipContext.Block.COLLIDER, ClipContext.Fluid.NONE, companion));
            double distance = hit.getType() == HitResult.Type.MISS
                    ? RAY_LENGTH
                    : Math.sqrt(hit.getLocation().distanceToSqr(from));
            sb.append("{\"dir\":\"").append(RAY_NAMES[i]).append("\",\"dist\":").append(fmt2(distance)).append('}');
        }
        sb.append(']');
    }

    /**
     * Diagnostic block: which goals are running right now and, for each gate, the first
     * failed condition. Makes goal starvation visible in one snapshot instead of across runs.
     */
    private static void appendGoals(StringBuilder sb, CompanionEntity companion) {
        sb.append("\"goals\":{\"active\":[");
        boolean first = true;
        for (var wrapped : companion.getGoalSelectorSafe().getAvailableGoals()) {
            if (!wrapped.isRunning()) {
                continue;
            }
            String name = wrapped.getGoal().getClass().getSimpleName();
            if (name.isEmpty()) {
                name = wrapped.getGoal().getClass().getName();
            }
            if (!first) {
                sb.append(',');
            }
            first = false;
            sb.append("{\"goal\":").append(q(name))
                    .append(",\"priority\":").append(wrapped.getPriority()).append('}');
        }
        sb.append("],\"blocked_by\":{");
        sb.append("\"survival\":").append(q(reason(companion.survivalGoal() == null ? null
                : companion.survivalGoal().gateReason())));
        sb.append(",\"combat\":").append(q(reason(companion.combatGoal() == null ? null
                : companion.combatGoal().gateReason())));
        sb.append(",\"work\":").append(q(reason(companion.workGoal() == null ? null
                : companion.workGoal().gateReason())));
        sb.append("}}");
    }

    private static String reason(String value) {
        return value == null ? "UNKNOWN(no goal instance)" : value;
    }

    private static void appendNearby(StringBuilder sb, CompanionEntity companion, Level level) {
        List<LivingEntity> nearby = new ArrayList<>(level.getEntitiesOfClass(
                LivingEntity.class,
                companion.getBoundingBox().inflate(NEARBY_RADIUS),
                entity -> entity != companion
                        && entity.isAlive()
                        && entity.distanceToSqr(companion) <= NEARBY_RADIUS * NEARBY_RADIUS));
        nearby.sort(Comparator.<LivingEntity>comparingDouble(e -> companion.distanceToSqr(e))
                .thenComparing(ThreatClassifier::typeId)
                .thenComparingInt(LivingEntity::getId));
        if (nearby.size() > MAX_NEARBY) {
            nearby = nearby.subList(0, MAX_NEARBY);
        }
        sb.append("\"nearby\":[");
        for (int i = 0; i < nearby.size(); i++) {
            LivingEntity entity = nearby.get(i);
            if (i > 0) {
                sb.append(',');
            }
            sb.append("{\"type\":").append(q(ThreatClassifier.typeId(entity)))
                    .append(",\"distance\":").append(fmt2(Math.sqrt(companion.distanceToSqr(entity))))
                    .append(",\"threat\":").append(ThreatClassifier.isHostile(entity)).append('}');
        }
        sb.append(']');
    }

    private static void appendGrid(StringBuilder sb, CompanionEntity companion, Level level) {
        BlockPos base = companion.blockPosition();
        sb.append("\"grid\":[");
        for (int dz = -GRID_RADIUS; dz <= GRID_RADIUS; dz++) {
            if (dz > -GRID_RADIUS) {
                sb.append(',');
            }
            sb.append('"');
            for (int dx = -GRID_RADIUS; dx <= GRID_RADIUS; dx++) {
                sb.append(gridChar(level, base.offset(dx, 0, dz)));
            }
            sb.append('"');
        }
        sb.append(']');
    }

    private static char gridChar(Level level, BlockPos pos) {
        BlockState state = level.getBlockState(pos);
        FluidState fluid = state.getFluidState();
        if (isHazard(state)) {
            return '!';
        }
        if (!fluid.isEmpty()) {
            return '~';
        }
        if (!state.getCollisionShape(level, pos).isEmpty()) {
            return '#';
        }
        return '.';
    }

    private static boolean isHazard(BlockState state) {
        return state.is(BlockTags.FIRE)
                || state.is(BlockTags.CAMPFIRES)
                || state.is(Blocks.MAGMA_BLOCK)
                || state.is(Blocks.CACTUS)
                || state.is(Blocks.SWEET_BERRY_BUSH)
                || state.is(Blocks.POWDER_SNOW);
    }

    private static String itemId(ItemStack stack) {
        if (stack.isEmpty()) {
            return "";
        }
        ResourceLocation key = net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(stack.getItem());
        return key == null ? "" : key.toString();
    }

    private static String fmt1(double value) {
        return String.format(Locale.ROOT, "%.1f", value);
    }

    private static String fmt2(double value) {
        return String.format(Locale.ROOT, "%.2f", value);
    }

    private static String q(String value) {
        StringBuilder sb = new StringBuilder(value.length() + 2);
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20 || c > 0x7e) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        sb.append('"');
        return sb.toString();
    }
}
