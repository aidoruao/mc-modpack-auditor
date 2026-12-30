package framebudgetcompat.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * v2.1.0: DynamicCrosshair state machine every 2nd client tick (fail-open).
 *
 * Spark profile 2026-12-30 16:14:11 (12A_BENCH, v2.0.1): fireClientTickPost 5.37 ms/tick,
 * CrosshairHandler#tick 0.180 (buildCrosshair 0.176, buildCrosshairAdvancedByHand 0.104,
 * buildCrosshairDynamic 0.104 - each raycasts/checks what the player looks at). 10 Hz
 * crosshair-shape refresh (max 50 ms lag when switching target). Descriptor verified with
 * javap -s on dynamiccrosshair-9.11+1.21.1-neoforge.jar: public static void tick()V.
 */
@Mixin(targets = "mod.crend.dynamiccrosshair.component.CrosshairHandler", remap = false)
public abstract class DynamicCrosshairTickCadenceMixin {
    @Unique
    private static long fbc$crosshairCalls;

    @Inject(method = "tick()V", at = @At("HEAD"), cancellable = true, remap = false)
    private static void fbc$cadence(CallbackInfo ci) {
        try {
            if ((fbc$crosshairCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
