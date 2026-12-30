package framebudgetcompat.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Spore particle tick on every 2nd call (fail-open, Level 3 bridge). v1.8.0.
 *
 * Post-v1.7.0 profile 06:04:00 (client Render thread): ParticleEngine#tick 3.81 ms/frame, of
 * which SporeParticle#tick was the largest particle class at 05:00:44 (0.85 ms/frame of 1.78).
 * Spore particles are per-entity particle state, so a cadence (not a worker) is the safe shape:
 * every 2nd tick() call of each SporeParticle is cancelled (particles animate at 10 Hz).
 * Fail-open.
 */
@Mixin(targets = "com.Harbinger.Spore.Particles.SporeParticle", remap = false)
public abstract class SporeParticleTickCadenceMixin {
    @Unique
    private static long fbc$sporeParticleCalls;

    @Inject(method = "tick()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$cadence(CallbackInfo ci) {
        try {
            if ((fbc$sporeParticleCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
