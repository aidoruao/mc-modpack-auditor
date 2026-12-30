package framebudgetcompat.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Spore BloodParticle tick on every 2nd call (fail-open, Level 3 bridge). v1.8.0.
 *
 * Post-v1.7.0 profile 06:04:00: ParticleEngine#tick 3.81 ms/frame. BloodParticle was the second
 * Spore particle class in the 05:00:44 profile (0.19 ms/frame). Same cadence shape as
 * SporeParticleTickCadenceMixin: every 2nd tick() call cancelled. Fail-open.
 */
@Mixin(targets = "com.Harbinger.Spore.Particles.BloodParticle", remap = false)
public abstract class BloodParticleTickCadenceMixin {
    @Unique
    private static long fbc$bloodParticleCalls;

    @Inject(method = "tick()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$cadence(CallbackInfo ci) {
        try {
            if ((fbc$bloodParticleCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
