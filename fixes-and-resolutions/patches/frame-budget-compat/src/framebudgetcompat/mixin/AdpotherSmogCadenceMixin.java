package framebudgetcompat.mixin;

import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.core.BlockPos;
import net.minecraft.util.RandomSource;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * AdPother Smog ambient particle tick on every 2nd call (fail-open, Level 3 bridge). v1.7.0.
 *
 * Spark 12-30 05:00:44: ClientLevel#animateTick 3.33 ms/frame of which adpother
 * Smog#onAmbientParticleTick 1.52 (DoublePipeline#sum 0.43, ReferencePipeline#toList 0.35,
 * AbstractPollution#isEmpty 0.34, GameWorld#getWindAt 0.26, WorldData#getEntityPollution 0.14).
 * The method is static, called from the adpother doAnimateTick mixin for block positions around
 * the player. Cadence: every 2nd call is cancelled (the per-call random check still runs on the
 * other half -> ambient smog particle spawn rate halves). Fail-open.
 */
@Mixin(targets = "com.endertech.minecraft.mods.adpother.renderers.Smog", remap = false)
public abstract class AdpotherSmogCadenceMixin {
    @Unique
    private static long fbc$smogCalls;

    @Inject(
        method = "onAmbientParticleTick(Lnet/minecraft/client/multiplayer/ClientLevel;Lnet/minecraft/util/RandomSource;Lnet/minecraft/core/BlockPos;)V",
        at = @At("HEAD"),
        cancellable = true,
        remap = false
    )
    private static void fbc$cadence(ClientLevel level, RandomSource random, BlockPos pos, CallbackInfo ci) {
        try {
            if ((fbc$smogCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
