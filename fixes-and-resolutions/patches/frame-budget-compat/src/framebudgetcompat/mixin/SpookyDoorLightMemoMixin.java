package framebudgetcompat.mixin;

import java.util.HashMap;
import java.util.Map;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.state.BlockState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * SpookyDoors SpookyDoorRenderer.getDoorLight: samples the lightmap at up to 8 points around the
 * door every frame for every tracked door. Spark 12:01:12 / 12:17:36: renderDoors ~1,120 ms/60 s,
 * getDoorLight ~445 ms. Memo getDoorLight's int result per (pos, state) for 4 game ticks
 * (250 ms at 20 TPS) in a small map (multiple doors in view would thrash a single slot).
 * Fail-open; bounded (cleared when > 512 entries).
 */
@Mixin(targets = "net.blay09.mods.spookydoors.client.render.SpookyDoorRenderer", remap = false)
public abstract class SpookyDoorLightMemoMixin {
    private static final Map<Long, long[]> FBC_LIGHT = new HashMap<>();
    private static final long FBC_BUCKETS = 4L;
    private static final int FBC_MAX = 512;
    private static final String FBC_DOOR_LIGHT =
        "getDoorLight(Lnet/minecraft/world/level/Level;Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/state/BlockState;F)I";

    private static long fbc$key(Level level, BlockPos pos, BlockState state) {
        return (pos.asLong() * 31L) ^ ((long) state.hashCode() << 21) ^ (System.identityHashCode(level) & 0xFFFFFL);
    }

    @Inject(method = FBC_DOOR_LIGHT, at = @At("HEAD"), cancellable = true, remap = false)
    private static void fbc$lightHead(Level level, BlockPos pos, BlockState state, float partialTick, CallbackInfoReturnable<Integer> cir) {
        try {
            if (level == null || pos == null || state == null) {
                return;
            }
            long key = fbc$key(level, pos, state);
            long[] entry = FBC_LIGHT.get(key);
            long bucket = level.getGameTime() / FBC_BUCKETS;
            if (entry != null && entry[0] == bucket) {
                cir.setReturnValue((int) entry[1]);
            }
        } catch (Throwable ignored) {
            // fail open: fall through to the original method
        }
    }

    @Inject(method = FBC_DOOR_LIGHT, at = @At("RETURN"), remap = false)
    private static void fbc$lightReturn(Level level, BlockPos pos, BlockState state, float partialTick, CallbackInfoReturnable<Integer> cir) {
        try {
            if (level == null || pos == null || state == null) {
                return;
            }
            if (FBC_LIGHT.size() > FBC_MAX) {
                FBC_LIGHT.clear();
            }
            long key = fbc$key(level, pos, state);
            FBC_LIGHT.put(key, new long[] { level.getGameTime() / FBC_BUCKETS, cir.getReturnValue() });
        } catch (Throwable ignored) {
            // fail open
        }
    }
}
