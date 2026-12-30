package framebudgetcompat.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * v2.1.0: Jade tooltip data refresh every 2nd client tick (fail-open).
 *
 * Spark profile 2026-12-30 16:14:11 (12A_BENCH, v2.0.1): fireClientTickPost 5.37 ms/tick, of
 * which Jade WailaTickHandler#tickClient 0.585 (BlockAccessorClientHandler#gatherComponents
 * 0.713 inclusive incl. HarvestToolProvider#appendTooltip 0.484). The tooltip target only
 * matters while the player is looking at a block; a 10 Hz refresh (100 ms) instead of 20 Hz
 * changes nothing visible. Descriptor verified with javap -s on Jade-1.21.1-NeoForge-15.10.6.jar.
 */
@Mixin(targets = "snownee.jade.overlay.WailaTickHandler", remap = false)
public abstract class JadeTickCadenceMixin {
    @Unique
    private static long fbc$jadeCalls;

    @Inject(method = "tickClient()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$cadence(CallbackInfo ci) {
        try {
            if ((fbc$jadeCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
