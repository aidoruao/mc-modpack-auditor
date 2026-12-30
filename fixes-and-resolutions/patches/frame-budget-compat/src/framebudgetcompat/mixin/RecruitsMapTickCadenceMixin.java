package framebudgetcompat.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * v2.1.0: Recruits world-map tile refresh every 2nd client tick (fail-open).
 *
 * Spark profile 2026-12-30 16:14:11 (12A_BENCH, v2.0.1): fireClientTickPost 5.37 ms/tick, of
 * which recruits ClientPlayerEvents#onClientTick 0.374 -> updateMapTiles ->
 * WorldMapCacheManager#updateCurrentTile 0.370 (discoverLoadedChunksAroundPlayer 0.215,
 * scheduleChunkBuilds 0.145, pollNextForBuild 0.100). onClientTick's body is
 * `if (!UpdateMapTiles.get()) return; updateMapTiles();` (javap on
 * recruits-1.21.1-1.15.2.jar); the map is only visible while its screen is open, and even then
 * a 10 Hz tile refresh is imperceptible. Descriptor verified with javap -s.
 */
@Mixin(targets = "com.talhanation.recruits.client.events.ClientPlayerEvents", remap = false)
public abstract class RecruitsMapTickCadenceMixin {
    @Unique
    private static long fbc$recruitsMapCalls;

    @Inject(
            method = "onClientTick(Lnet/neoforged/neoforge/client/event/ClientTickEvent$Post;)V",
            at = @At("HEAD"),
            cancellable = true,
            remap = false)
    private void fbc$cadence(net.neoforged.neoforge.client.event.ClientTickEvent.Post event, CallbackInfo ci) {
        try {
            if ((fbc$recruitsMapCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
