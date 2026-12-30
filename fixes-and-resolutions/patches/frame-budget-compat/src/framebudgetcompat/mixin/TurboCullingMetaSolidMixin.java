package framebudgetcompat.mixin;

import framebudgetcompat.section.FbcSectionMeta;
import framebudgetcompat.section.MetaClassifier;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.BlockGetter;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

/**
 * First consumer of the v1.9.0 16-bit section cache: TurboCulling#rayClear answers
 * BlockState#isSolidRender(BlockGetter, BlockPos) from the section cell metadata (bit 0 =
 * full/occluding solid) when the cell is not flagged needsLiveFallback (bit 7), instead of
 * running the shape query. Cells flagged fallback (slabs, stairs, fences, block entities,
 * shape-dependent modded blocks) and all errors fall back to the original call.
 */
@Mixin(value = com.omar.turbofps.TurboCulling.class, remap = false)
public abstract class TurboCullingMetaSolidMixin {
    @Redirect(
        method = "rayClear(Lnet/minecraft/client/multiplayer/ClientLevel;DDDDDD)Z",
        at = @At(value = "INVOKE", target = "Lnet/minecraft/world/level/block/state/BlockState;isSolidRender(Lnet/minecraft/world/level/BlockGetter;Lnet/minecraft/core/BlockPos;)Z"),
        remap = false
    )
    private static boolean fbc$metaSolid(BlockState state, BlockGetter level, BlockPos pos) {
        try {
            if (level instanceof ClientLevel cl) {
                int cx = pos.getX() >> 4;
                int cz = pos.getZ() >> 4;
                if (cl.hasChunk(cx, cz)) {
                    LevelChunk chunk = cl.getChunk(cx, cz);
                    int si = (pos.getY() >> 4) - (chunk.getMinBuildHeight() >> 4);
                    LevelChunkSection sec = chunk.getSection(si);
                    if (sec instanceof FbcSectionMeta meta) {
                        short[] m = meta.fbc$meta();
                        if (m == null) {
                            if (sec.hasOnlyAir()) {
                                return false;
                            }
                        } else {
                            int idx = ((pos.getY() & 15) << 8) | ((pos.getZ() & 15) << 4) | (pos.getX() & 15);
                            short cell = m[idx];
                            if ((cell & MetaClassifier.FALLBACK) == 0) {
                                return (cell & MetaClassifier.FULL_SOLID) != 0;
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
            // fail-open: run the original shape query
        }
        return state.isSolidRender(level, pos);
    }
}
