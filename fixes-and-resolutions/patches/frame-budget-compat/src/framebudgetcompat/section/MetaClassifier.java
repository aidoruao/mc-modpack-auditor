package framebudgetcompat.section;

import java.util.concurrent.ConcurrentHashMap;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.shapes.VoxelShape;

/**
 * Pure, side-effect-free classification of a BlockState into the 16-bit section cell metadata.
 *
 * Bit layout (short per cell):
 *   bit0     FULL_SOLID  (0x1): full collision shape and isSolidRender(EMPTY,ZERO) == full
 *   bit1     COLLISION   (0x2): collision shape non-empty
 *   bit2     LIQUID      (0x4): getFluidState() non-empty
 *   bits3-6  light emission (0x78): (getLightEmission() & 0xF) << 3
 *   bit7     FALLBACK    (0x80): hasBlockEntity / non-full non-empty shape / isSolidRender != full
 *                               / path type uncacheable (mod path hook or unrepresentable)
 *   bits8-12 PATH        (0x1F00): PathType.ordinal()+1 (0 = air -> OPEN), v2.0.0.
 *            PathClassifier replicates WalkNodeEvaluator#getPathTypeFromState(state-only) so
 *            PathfindingContext#getPathTypeFromState can answer from the section cache for
 *            every non-FALLBACK cell (see FbcPathMeta). Bits13-15 stay 0.
 *
 * The classify result depends only on the BlockState (EmptyBlockGetter.INSTANCE + BlockPos.ZERO),
 * so it is memoised per BlockState object (identity) in a bounded ConcurrentHashMap; the lazy
 * 4096-cell section build is then mostly map hits when pathfinding builds a section on the
 * server thread.
 */
public final class MetaClassifier {
    public static final short FULL_SOLID = 1;
    public static final short COLLISION = 2;
    public static final short LIQUID = 4;
    public static final short LIGHT_SHIFT = 3;
    public static final short LIGHT_MASK = 0x78;
    public static final short FALLBACK = 128;
    public static final short PATH_SHIFT = 8;
    public static final short PATH_MASK = 0x1F00;

    private static final int CACHE_MAX = 131072;
    private static final ConcurrentHashMap<BlockState, Short> CACHE = new ConcurrentHashMap<>();

    private static final EmptyBlockGetter EMPTY = EmptyBlockGetter.INSTANCE;
    private static final BlockPos ZERO = BlockPos.ZERO;

    private MetaClassifier() {
    }

    /**
     * getLightEmission() is the only light accessor on BlockStateBase in 1.21.1 (the 2-arg
     * Block replacement does not exist here); the deprecation is suppressed for that reason.
     */
    @SuppressWarnings("deprecation")
    public static short classify(BlockState state) {
        if (state == null || state.isAir()) {
            return 0;
        }
        Short cached = CACHE.get(state);
        if (cached != null) {
            return cached;
        }
        int bits = 0;
        VoxelShape shape = state.getCollisionShape(EMPTY, ZERO);
        boolean full = Block.isShapeFullBlock(shape);
        if (!shape.isEmpty()) {
            bits |= COLLISION;
        }
        if (full) {
            bits |= FULL_SOLID;
        }
        if (!state.getFluidState().isEmpty()) {
            bits |= LIQUID;
        }
        int light = state.getLightEmission();
        if (light > 0) {
            bits |= (light & 0xF) << LIGHT_SHIFT;
        }
        boolean fallback = state.hasBlockEntity()
                || (!full && !shape.isEmpty())
                || (state.isSolidRender(EMPTY, ZERO) != full);
        int pathOrd = PathClassifier.ordinalPlusOne(state);
        if (pathOrd > 0) {
            bits |= (pathOrd << PATH_SHIFT) & PATH_MASK;
        } else {
            fallback = true;
        }
        if (fallback) {
            bits |= FALLBACK;
        }
        short result = (short) bits;
        if (CACHE.size() < CACHE_MAX) {
            CACHE.putIfAbsent(state, result);
        }
        return result;
    }
}
