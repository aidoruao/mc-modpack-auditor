package framebudgetcompat.mixin;

import net.minecraft.client.multiplayer.ClientLevel;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Vettura dynamic-light occupancy grid rebuild on every 2nd frame (fail-open, Level 3 bridge).
 * v1.7.0.
 *
 * Spark 12-30 05:00:44: render-stage listener dispatch 4.32 ms/frame, of which vettura
 * DynamicLights#stage 1.51 -> DynamicLights#begin -> OccupancyGrid#update 1.44 (and
 * OccupancyGrid#build 1.35 self). The grid is rebuilt every frame in
 * DynamicLights.begin (RenderLevelStageEvent). Cadence: cancel every 2nd call of
 * OccupancyGrid.update (the previous frame's grid is kept for one extra frame; block-light
 * occlusion for dynamic lights updates at 10 Hz). Fail-open.
 */
@Mixin(targets = "com.antaurora.vettura.client.light.OccupancyGrid", remap = false)
public abstract class VetturaDynamicLightsGridCadenceMixin {
    @Unique
    private static long fbc$gridCalls;

    @Inject(
        method = "update(Lnet/minecraft/client/multiplayer/ClientLevel;DDDZ)V",
        at = @At("HEAD"),
        cancellable = true,
        remap = false
    )
    private void fbc$cadence(ClientLevel level, double x, double y, double z, boolean flag, CallbackInfo ci) {
        try {
            if ((fbc$gridCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
