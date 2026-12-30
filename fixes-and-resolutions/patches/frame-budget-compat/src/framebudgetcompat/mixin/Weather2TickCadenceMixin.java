package framebudgetcompat.mixin;

import net.neoforged.neoforge.client.event.ClientTickEvent;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Weather2 ClientTickHandler#tick (ClientTickEvent.Pre) on every 2nd client tick (fail-open,
 * Level 3 bridge). v1.7.0.
 *
 * Spark 12-30 05:00:44: fireClientTickPre 1.20 ms/frame, of which weather2 ClientTickHandler#tick
 * 0.84: ClientTickHandler#onTickInGame -> WeatherManagerClient#tick 0.54 (StormObject#tick
 * 0.52), extendedrenderer ParticleManagerExtended#tick 0.19, SceneEnhancer#tickClient 0.10.
 * Cadence: cancel every 2nd call (storm/weather objects tick at 10 Hz). Fail-open.
 */
@Mixin(targets = "weather2.ClientTickHandler", remap = false)
public abstract class Weather2TickCadenceMixin {
    @Unique
    private static long fbc$weatherCalls;

    @Inject(method = "tick(Lnet/neoforged/neoforge/client/event/ClientTickEvent$Pre;)V", at = @At("HEAD"), cancellable = true, remap = false)
    private static void fbc$cadence(ClientTickEvent.Pre event, CallbackInfo ci) {
        try {
            if ((fbc$weatherCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
