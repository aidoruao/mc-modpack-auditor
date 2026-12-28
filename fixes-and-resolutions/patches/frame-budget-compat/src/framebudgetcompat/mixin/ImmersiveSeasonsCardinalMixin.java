package framebudgetcompat.mixin;

import net.minecraft.server.level.ServerLevel;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

/**
 * Immersive Seasons post-tick snow/freeze: ImmersiveSeasonsEvents.onWorldTick guards a queued
 * chunk with hasChunk(center) and the four DIAGONAL corners (bytecode offsets 82-158) but not
 * the four CARDINAL neighbours. Utils.setBlock uses flags 3 (neighbour updates), so a block on a
 * chunk-edge column reads a cardinal neighbour chunk; Level.getChunk(x,z,FULL,true) then blocks
 * the server thread in ServerChunkCache#getChunkBlocking (Spark 12:47:08: onWorldTick 5,604 ms,
 * getChunkBlocking 4,592, Unsafe#park 3,572).
 *
 * Redirect the FIRST hasChunk call (ordinal 0, the centre check) so the chunk is only processed
 * when its centre AND all four cardinal neighbours are loaded. If not, the original loop re-adds
 * the chunk to the queue and moves on — no blocking load. Fail-open: on any error the original
 * check's result is returned unchanged.
 */
@Mixin(targets = "net.cerealcamera.immersive_seasons.ImmersiveSeasonsEvents", remap = false)
public abstract class ImmersiveSeasonsCardinalMixin {
    @Redirect(
        method = "onWorldTick(Lnet/minecraft/server/level/ServerLevel;)V",
        at = @At(
            value = "INVOKE",
            target = "Lnet/minecraft/server/level/ServerLevel;hasChunk(II)Z",
            ordinal = 0
        ),
        remap = false
    )
    private static boolean fbc$cardinalHasChunk(ServerLevel level, int x, int z) {
        boolean center = false;
        try {
            center = level.hasChunk(x, z);
            if (!center) {
                return false;
            }
            return level.hasChunk(x - 1, z) && level.hasChunk(x + 1, z)
                && level.hasChunk(x, z - 1) && level.hasChunk(x, z + 1);
        } catch (Throwable ignored) {
            return center;
        }
    }
}
