package framebudgetcompat.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * BetterBreaking (realisticbreaking 1.3.1) break-debris physics on every 2nd client tick
 * (fail-open, Level 3 bridge). v1.7.0.
 *
 * Spark 12-30 05:00:44: BetterBreakingClient#onClientTick 1.68 ms/frame -> EffectManager#tick ->
 * tickEffects 1.68 -> Physics#step 1.32 (solve 0.61, gather 0.24, solveEach 0.23),
 * BreakEffect#tickBlock 0.24. EffectManager#tick()V has no early exit when effects exist.
 * Cadence: every 2nd call of EffectManager.tick() is cancelled in v1.7.0; v1.8.0 widens that to
 * 1-in-3 (EffectManager#tick still ran 2.12 ms/frame in the post-v1.7.0 profile). Fail-open.
 */
@Mixin(targets = "dev.fallingcloud.betterbreaking.fx.EffectManager", remap = false)
public abstract class BetterBreakingTickCadenceMixin {
    @Unique
    private static long fbc$bbCalls;

    @Inject(method = "tick()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$cadence(CallbackInfo ci) {
        try {
            if ((fbc$bbCalls++ % 3L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
