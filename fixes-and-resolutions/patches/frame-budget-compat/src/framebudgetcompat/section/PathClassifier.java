package framebudgetcompat.section;

import java.lang.reflect.Method;
import net.minecraft.tags.BlockTags;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.block.BaseRailBlock;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.FenceGateBlock;
import net.minecraft.world.level.block.LeavesBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.material.FluidState;
import net.minecraft.world.level.pathfinder.NodeEvaluator;
import net.minecraft.world.level.pathfinder.PathComputationType;
import net.minecraft.world.level.pathfinder.PathType;

/**
 * Pure, BlockState-only replica of the 1.21.1 NeoForge WalkNodeEvaluator#getPathTypeFromState
 * decision tree (verified with javap against neoforge-21.1.268-client.jar
 * net.minecraft.world.level.pathfinder.WalkNodeEvaluator#getPathTypeFromState(BlockGetter,BlockPos),
 * which is state-based after the initial getBlockState call).
 *
 * Returns null ("needs live fallback") when the block or its fluid type can override the
 * NeoForge path hooks (getBlockPathType / getAdjacentBlockPathType / isBurning) — those
 * overrides may read the real BlockGetter/BlockPos, so the live call must run for them.
 *
 * Only used at section-cache build time (MetaClassifier), never per tick.
 */
public final class PathClassifier {
    private static final EmptyBlockGetter EMPTY = EmptyBlockGetter.INSTANCE;
    private static final net.minecraft.core.BlockPos ZERO = net.minecraft.core.BlockPos.ZERO;

    /** Max ordinal representable in bits 8-12 of the cell metadata (5 bits). */
    public static final int MAX_ORDINAL = 30;

    /** True when the class (or a mod superclass) declares one of the NeoForge path hooks. */
    private static final ClassValue<Boolean> HOOK_OVERRIDE = new ClassValue<>() {
        @Override
        protected Boolean computeValue(Class<?> type) {
            try {
                for (Class<?> c = type; c != null && c != Object.class; c = c.getSuperclass()) {
                    String name = c.getName();
                    if (name.startsWith("net.minecraft.") || name.startsWith("net.neoforged.")) {
                        break;
                    }
                    for (Method m : c.getDeclaredMethods()) {
                        String mn = m.getName();
                        if (mn.equals("getBlockPathType") || mn.equals("getAdjacentBlockPathType") || mn.equals("isBurning")) {
                            return Boolean.TRUE;
                        }
                    }
                }
                return Boolean.FALSE;
            } catch (Throwable t) {
                // fail-open: an unreadable class means "assume it hooks path types" -> live call
                return Boolean.TRUE;
            }
        }
    };

    private PathClassifier() {
    }

    private static boolean overridesHooks(Class<?> type) {
        return type != null && HOOK_OVERRIDE.get(type);
    }

    /** PathType ordinal + 1 for bits 8-12; 0 = uncacheable (FALLBACK). */
    public static int ordinalPlusOne(BlockState state) {
        try {
            PathType type = classify(state);
            if (type == null) {
                return 0;
            }
            int ordinal = type.ordinal();
            return ordinal >= 0 && ordinal <= MAX_ORDINAL ? ordinal + 1 : 0;
        } catch (Throwable t) {
            return 0;
        }
    }

    /** Exact PathType for a BlockState, or null when the live hook must run. */
    public static PathType classify(BlockState state) {
        if (state == null) {
            return null;
        }
        Block block = state.getBlock();
        FluidState fluid = state.getFluidState();
        if (overridesHooks(block.getClass())) {
            return null;
        }
        if (!fluid.isEmpty()) {
            if (overridesHooks(fluid.getType().getClass())
                    || overridesHooks(fluid.getType().getFluidType().getClass())) {
                return null;
            }
        }

        // NeoForge IBlockExtension#getBlockPathType default (Blocks.LAVA -> LAVA,
        // isBurning -> DAMAGE_FIRE, else null) is state-only for non-override blocks.
        PathType blockHook = state.getBlockPathType(EMPTY, ZERO, null);
        if (blockHook != null) {
            return blockHook;
        }
        if (state.isAir()) {
            return PathType.OPEN;
        }
        if (state.is(BlockTags.TRAPDOORS) || state.is(Blocks.LILY_PAD) || state.is(Blocks.BIG_DRIPLEAF)) {
            return PathType.TRAPDOOR;
        }
        if (state.is(Blocks.POWDER_SNOW)) {
            return PathType.POWDER_SNOW;
        }
        if (state.is(Blocks.CACTUS) || state.is(Blocks.SWEET_BERRY_BUSH)) {
            return PathType.DAMAGE_OTHER;
        }
        if (state.is(Blocks.HONEY_BLOCK)) {
            return PathType.STICKY_HONEY;
        }
        if (state.is(Blocks.COCOA)) {
            return PathType.COCOA;
        }
        if (state.is(Blocks.WITHER_ROSE) || state.is(Blocks.POINTED_DRIPSTONE)) {
            return PathType.DAMAGE_CAUTIOUS;
        }
        // IFluidStateExtension#getBlockPathType -> FluidType.pathType field (state/type constant).
        PathType fluidType = fluid.getBlockPathType(EMPTY, ZERO, null, false);
        if (fluidType != null) {
            return fluidType;
        }
        if (!fluid.isEmpty() && fluid.getAdjacentBlockPathType(EMPTY, ZERO, null, PathType.OPEN) != null) {
            // configured FluidType.adjacentPathType: checkNeighbourBlocks would return it -> live
            return null;
        }
        if (fluid.is(FluidTags.LAVA)) {
            return PathType.LAVA;
        }
        if (NodeEvaluator.isBurningBlock(state)) {
            return PathType.DAMAGE_FIRE;
        }
        if (block instanceof DoorBlock door) {
            if (state.getValue(DoorBlock.OPEN)) {
                return PathType.DOOR_OPEN;
            }
            return door.type().canOpenByHand() ? PathType.DOOR_WOOD_CLOSED : PathType.DOOR_IRON_CLOSED;
        }
        if (block instanceof BaseRailBlock) {
            return PathType.RAIL;
        }
        if (block instanceof LeavesBlock) {
            return PathType.LEAVES;
        }
        if (state.is(BlockTags.FENCES) || state.is(BlockTags.WALLS)
                || (block instanceof FenceGateBlock && !state.getValue(FenceGateBlock.OPEN))) {
            return PathType.FENCE;
        }
        if (!state.isPathfindable(PathComputationType.LAND)) {
            return PathType.BLOCKED;
        }
        PathType fluidType2 = fluid.getBlockPathType(EMPTY, ZERO, null, true);
        if (fluidType2 != null) {
            return fluidType2;
        }
        if (fluid.is(FluidTags.WATER)) {
            return PathType.WATER;
        }
        return PathType.OPEN;
    }
}
