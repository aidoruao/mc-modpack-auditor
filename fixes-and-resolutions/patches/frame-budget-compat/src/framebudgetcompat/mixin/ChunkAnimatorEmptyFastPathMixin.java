package framebudgetcompat.mixin;

import astryxion.chunkanimator.handler.AnimationHandler;
import it.unimi.dsi.fastutil.longs.Long2ObjectMap;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * ChunkAnimator: every chunk-layer draw batch calls IndigoSectionAnimation.isAnimating ->
 * AnimationHandler.getAnimationData(long) -> Long2ObjectOpenHashMap.get, even when no section is
 * animating (the map is empty). Spark 02:44:54: Long2ObjectOpenHashMap#get self 428 ms in the
 * DefaultChunkRenderer#render stack. Fast path: when the animation map is empty, return null
 * immediately (same value the map lookup returns); no hash lookup.
 */
@Mixin(value = AnimationHandler.class, remap = false)
public abstract class ChunkAnimatorEmptyFastPathMixin {
    @Shadow
    @Final
    private Long2ObjectMap<?> sectionTimeStamps;

    @Inject(method = "getAnimationData(J)Lastryxion/chunkanimator/handler/AnimationHandler$AnimationData;", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$emptyFastPath(long key, CallbackInfoReturnable<Object> cir) {
        try {
            if (sectionTimeStamps != null && sectionTimeStamps.isEmpty()) {
                cir.setReturnValue(null);
            }
        } catch (Throwable ignored) {
            // fail open: fall through to the original lookup
        }
    }
}
