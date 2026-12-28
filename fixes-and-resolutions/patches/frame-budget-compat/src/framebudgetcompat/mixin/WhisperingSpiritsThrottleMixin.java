package framebudgetcompat.mixin;

import net.minecraft.world.entity.Entity;
import net.neoforged.neoforge.event.tick.PlayerTickEvent;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Whispering Spirits: PlayerLookAtSpiritProcedure#execute runs a for (i &lt; 100) loop per player
 * tick, each iteration doing up to 24 Level.clip raycasts (3/9/15/24; hit jumps to the next
 * iteration at distance+1). Spark 03:13:23: 1,392 ms client (0.8 ms/frame) + 1,284 ms server.
 * The spirit "being looked at" check does not need per-tick resolution: run it every 4th player
 * tick (tickCount % 4 == 0). Detection latency changes by at most 3 ticks (0.15 s).
 * Fail-open: any error lets the original run.
 */
@Mixin(targets = "net.locallupo.whisperingspirits.procedures.PlayerLookAtSpiritProcedure", remap = false)
public abstract class WhisperingSpiritsThrottleMixin {
    @Inject(method = "onPlayerTick(Lnet/neoforged/neoforge/event/tick/PlayerTickEvent$Post;)V", at = @At("HEAD"), cancellable = true, remap = false)
    private static void fbc$throttleLookAtSpirit(PlayerTickEvent.Post event, CallbackInfo ci) {
        try {
            Entity entity = event.getEntity();
            if (entity != null && (entity.tickCount & 3) != 0) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail open
        }
    }
}
