package framebudgetcompat.mixin;

import com.omar.turbofps.TurboCulling;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Constant;
import org.spongepowered.asm.mixin.injection.ModifyConstant;

/**
 * TurboFPS TurboCulling: isOccluded re-runs the block-state raycast every 6 frames per entity
 * (RECHECK_FRAMES, hard-coded as 6L in the cache-age test and 6 in the floorMod stagger).
 * Spark 02:44:54: rayClear self 2,636 ms (0.86 ms/frame). Raise the recheck cadence to 12 frames
 * (0.2 s at 60 fps): halves the raycasts; a previously occluded entity can stay hidden at most
 * 12 frames after it becomes visible. MAX_CHECKS_PER_FRAME=150 is unchanged.
 */
@Mixin(value = TurboCulling.class, remap = false)
public abstract class TurboCullingRecheckMixin {
    @ModifyConstant(method = "isOccluded", constant = @Constant(longValue = 6L), remap = false)
    private static long fbc$recheckFramesLong(long original) {
        return 12L;
    }

    @ModifyConstant(method = "isOccluded", constant = @Constant(intValue = 6), remap = false)
    private static int fbc$recheckFramesInt(int original) {
        return 12;
    }

    /**
     * v1.8.0: per-frame occlusion check cap MAX_CHECKS_PER_FRAME (sipush 150 in isOccluded) -> 48.
     * Post-v1.7.0 profile 06:04:00: shouldRender 1.52 ms/frame, rayClear self ~1.3 ms. The 150
     * checks/frame each run up to 2 DDA rayClear walks; 48 caps the ray work at ~1/3 while
     * entities beyond the cap keep their last result for a frame.
     */
    @ModifyConstant(method = "isOccluded", constant = @Constant(intValue = 150), remap = false)
    private static int fbc$maxChecksPerFrame(int original) {
        return 48;
    }
}
