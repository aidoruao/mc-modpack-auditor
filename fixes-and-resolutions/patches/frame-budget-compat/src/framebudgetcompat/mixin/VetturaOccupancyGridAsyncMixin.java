package framebudgetcompat.mixin;

import framebudgetcompat.section.FbcSectionMeta;
import framebudgetcompat.vettura.FbcVetturaGrid;
import it.unimi.dsi.fastutil.longs.LongLinkedOpenHashSet;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.core.SectionPos;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * v2.1.0: Vettura OccupancyGrid#build off the render thread.
 *
 * Spark profile 2026-12-30 16:14:11 (12A_BENCH, v2.0.1): DynamicLights#stage 1.225 ms/tick,
 * OccupancyGrid#update 1.138, OccupancyGrid#build 1.118 (self 1.028) -- the 4096-cell section
 * scan inside update()'s 1 ms budget loop.
 *
 * Mechanism (same one-frame snapshot pattern as CelestechSkyAsync):
 *   1. update() HEAD: worker results that finished since the last frame are promoted into the
 *      grid's own `urgent` set (only while the key is still inside the 8x8x8 window), so the next
 *      budget-loop pop consumes them.
 *   2. build(key) HEAD: resolve chunk/section as the original does. When a result for the
 *      section's current meta version exists it is armed (FbcVetturaGrid.setCurrent) and the
 *      original build() runs with its single LevelChunkSection#getBlockState call redirected:
 *      air -> Blocks.AIR state (isAir -> 0), solid -> Blocks.STONE state (isSolidRender -> 255),
 *      FALLBACK -> the original section.getBlockState(x,y,z) so value() computes the exact
 *      partial height on the render thread. No result yet: submit the worker job (short[4096]
 *      meta snapshot only) and cancel this frame; the key comes back via step 1.
 *   3. build(key) RETURN: the armed array is cleared.
 *
 * Shadows are private fields declared on OccupancyGrid only (verified with javap on
 * vettura-neoforge-1.21.1-1.2.9.jar): level, flat, minX/minY/minZ, slotKey, urgent, queue.
 * Fail-open: any Throwable leaves the original build() path to run unchanged.
 */
@Mixin(targets = "com.antaurora.vettura.client.light.OccupancyGrid", remap = false)
public abstract class VetturaOccupancyGridAsyncMixin {
    @Shadow private ClientLevel level;
    @Shadow private boolean flat;
    @Shadow private int minX;
    @Shadow private int minY;
    @Shadow private int minZ;
    @Shadow private long[] slotKey;
    @Shadow private LongLinkedOpenHashSet urgent;
    @Shadow private LongLinkedOpenHashSet queue;

    /** Exact replica of OccupancyGrid#holds(long) (section window + slotKey check). */
    @Unique
    private boolean fbc$inWindow(long key) {
        int x = SectionPos.x(key);
        int y = SectionPos.y(key);
        int z = SectionPos.z(key);
        if (x < this.minX || x >= this.minX + 8) {
            return false;
        }
        if (y < this.minY || y >= this.minY + 8) {
            return false;
        }
        if (z < this.minZ || z >= this.minZ + 8) {
            return false;
        }
        return this.slotKey[((x & 7) | ((y & 7) << 3) | ((z & 7) << 6))] == key;
    }

    @Inject(method = "update(Lnet/minecraft/client/multiplayer/ClientLevel;DDDZ)V", at = @At("HEAD"), remap = false)
    private void fbc$promoteReady(ClientLevel level, double x, double y, double z, boolean flag, CallbackInfo ci) {
        try {
            for (Long boxed : FbcVetturaGrid.readyKeys()) {
                if (boxed == null) {
                    continue;
                }
                long key = boxed;
                if (this.fbc$inWindow(key)) {
                    this.urgent.add(key);
                } else {
                    FbcVetturaGrid.discard(key);
                }
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }

    @Inject(method = "build(J)V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$buildHead(long key, CallbackInfo ci) {
        try {
            FbcVetturaGrid.clearCurrent();
            if (!this.fbc$inWindow(key)) {
                return; // original returns immediately too
            }
            int sx = SectionPos.x(key);
            int sy = SectionPos.y(key);
            int sz = SectionPos.z(key);
            ClientLevel lvl = this.level;
            if (lvl == null) {
                FbcVetturaGrid.discard(key);
                return;
            }
            LevelChunk chunk = lvl.getChunkSource().getChunk(sx, sz, false);
            if (chunk == null) {
                FbcVetturaGrid.discard(key);
                return; // original uploads zeros
            }
            int idx = chunk.getSectionIndexFromSectionY(sy);
            if (idx < 0 || idx >= chunk.getSectionsCount()) {
                FbcVetturaGrid.discard(key);
                return;
            }
            LevelChunkSection section = chunk.getSection(idx);
            if (section == null || section.hasOnlyAir() || !(section instanceof FbcSectionMeta meta)) {
                FbcVetturaGrid.discard(key);
                return; // original uploads zeros / fail-open when the meta mixin is absent
            }
            short[] cells = meta.fbc$meta();
            if (cells == null) {
                FbcVetturaGrid.discard(key);
                return; // meta build failed -> original
            }
            int version = meta.fbc$version();
            FbcVetturaGrid.Result result = FbcVetturaGrid.take(key);
            if (result != null && result.kind != null && result.version == version) {
                this.queue.remove(key);
                this.urgent.remove(key);
                FbcVetturaGrid.setCurrent(result.kind);
                return; // original build() loop runs, getBlockState redirected
            }
            // no usable result: submit (deduplicated per key+version) and skip this frame
            FbcVetturaGrid.submit(key, cells, version, this.flat);
            ci.cancel();
        } catch (Throwable ignored) {
            FbcVetturaGrid.clearCurrent();
        }
    }

    @Inject(method = "build(J)V", at = @At("RETURN"), remap = false)
    private void fbc$buildReturn(long key, CallbackInfo ci) {
        FbcVetturaGrid.clearCurrent();
    }

    /**
     * The single LevelChunkSection#getBlockState(III) call inside build(J)V (loop cell lookup).
     * kind 0 -> Blocks.AIR state (isAir() true -> buffer 0); kind 1 -> Blocks.STONE state
     * (isSolidRender(level, pos) true -> value() 255); kind 2 -> the real state (value()).
     */
    @Redirect(
            method = "build(J)V",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/world/level/chunk/LevelChunkSection;getBlockState(III)Lnet/minecraft/world/level/block/state/BlockState;"),
            remap = false)
    private BlockState fbc$fastState(LevelChunkSection section, int x, int y, int z) {
        try {
            byte[] kind = FbcVetturaGrid.current();
            if (kind != null) {
                int i = this.flat
                        ? (((y & 15) << 8) | ((x & 15) << 4) | (z & 15))
                        : (((z & 15) << 8) | ((y & 15) << 4) | (x & 15));
                byte k = kind[i];
                if (k == 0) {
                    return Blocks.AIR.defaultBlockState();
                }
                if (k == 1) {
                    return Blocks.STONE.defaultBlockState();
                }
            }
        } catch (Throwable ignored) {
            // fail-open: real state
        }
        return section.getBlockState(x, y, z);
    }
}
