package framebudgetcompat.section;

import net.minecraft.core.BlockPos;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.shapes.VoxelShape;

/** Pure, side-effect-free classification of a BlockState into the 16-bit section cell metadata. */
public final class MetaClassifier {
    public static final short FULL_SOLID = 1;
    public static final short COLLISION = 2;
    public static final short LIQUID = 4;
    public static final short LIGHT_SHIFT = 3;
    public static final short LIGHT_MASK = 0x78;
    public static final short FALLBACK = 128;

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
        if (fallback) {
            bits |= FALLBACK;
        }
        return (short) bits;
    }
}
