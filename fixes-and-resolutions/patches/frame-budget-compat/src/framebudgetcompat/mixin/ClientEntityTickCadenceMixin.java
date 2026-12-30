package framebudgetcompat.mixin;

import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Player;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Client-side entity tick cadence for entities far from the player (fail-open, Level 3 bridge).
 * v1.7.0.
 *
 * Spark 12-30 05:00:44 (client Render thread, 1,034 frames / 60 s): ClientLevel#tickNonPassenger
 * 8.85 ms/frame: anthology scaleEntityTick 3.64, fireEntityTickPre 1.83, fireEntityTickPost 0.31,
 * lambdynlights onTickNonPassenger 0.46 (the 2.50 ms player tick and 0.67 ms block entities are
 * not part of it). Save scan around the join position: 44 of 418 entities within 160 blocks are
 * within 32 blocks (10.5 %).
 *
 * Rule: an entity farther than 32 blocks (horizontal-free 3D distance to the client player) is
 * ticked once every 4 game frames; entities within 32 blocks, the player, players, and anything
 * carrying passengers keep the vanilla per-frame tick. tickCount is advanced on the skipped
 * frames so it still counts game ticks (and the v1.6.3 ItemTickCadenceMixin phase
 * tickCount % 4 == 0 keeps its alignment: a far entity is ticked when the vanilla tickCount++
 * lands on a multiple of 4).
 *
 * Fail-open: any Throwable in the handler leaves the vanilla tick to run.
 */
@Mixin(value = ClientLevel.class, remap = false)
public abstract class ClientEntityTickCadenceMixin {
    private static final double FBC_NEAR_DIST_SQR = 32.0 * 32.0;
    private static final int FBC_FAR_CADENCE = 4;

    @Inject(method = "tickNonPassenger(Lnet/minecraft/world/entity/Entity;)V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$farEntityCadence(Entity entity, CallbackInfo ci) {
        try {
            if (entity == null || entity instanceof Player) {
                return;
            }
            if (!entity.getPassengers().isEmpty()) {
                return; // vehicles keep their passenger loop
            }
            Minecraft mc = Minecraft.getInstance();
            if (mc == null || mc.player == null || mc.player == entity) {
                return;
            }
            if (entity.distanceToSqr(mc.player) <= FBC_NEAR_DIST_SQR) {
                return; // near: full rate
            }
            if (((entity.tickCount + 1) & (FBC_FAR_CADENCE - 1)) == 0) {
                return; // ticked frame: vanilla tickCount++ lands on a multiple of 4
            }
            entity.tickCount += 1; // skipped frame still counts the game tick
            ci.cancel();
        } catch (Throwable ignored) {
            // fail-open: run the original tick
        }
    }
}
