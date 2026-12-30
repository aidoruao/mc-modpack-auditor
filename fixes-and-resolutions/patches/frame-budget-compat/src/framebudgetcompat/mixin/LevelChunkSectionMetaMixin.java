package framebudgetcompat.mixin;

import framebudgetcompat.section.FbcSectionMeta;
import framebudgetcompat.section.FbcWorkerPool;
import framebudgetcompat.section.MetaClassifier;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunkSection;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Dirty-on-write 16-bit section metadata cache (v1.9.0, fail-open).
 *
 * Lazy short[4096] per LevelChunkSection (null for hasOnlyAir sections = 16 KiB saved each;
 * 4096 * 2 bytes = 8 KiB per non-empty section). Built on first fbc$meta() call (main thread,
 * reads getBlockState(III) per cell once), then kept up to date incrementally: setBlockState
 * RETURN rewrites exactly the one changed cell (index (y<<8)|(z<<4)|x). No per-frame scanning;
 * zero work on frames where no block changes.
 *
 * After a build a worker-pool job derives a 64-long solid bitmask (bit 0 of each cell) and
 * publishes it through a volatile reference; readers may use either.
 */
@Mixin(LevelChunkSection.class)
public abstract class LevelChunkSectionMetaMixin implements FbcSectionMeta {
    @Unique private volatile short[] fbc$meta;
    @Unique private volatile long[] fbc$solidBits;
    @Unique private volatile boolean fbc$built;
    @Unique private volatile boolean fbc$building;

    @Override
    public short[] fbc$meta() {
        short[] m = this.fbc$meta;
        if (m != null || this.fbc$built) {
            return m;
        }
        try {
            if (this.fbc$building) {
                return null;
            }
            this.fbc$building = true;
            LevelChunkSection self = (LevelChunkSection) (Object) this;
            if (self.hasOnlyAir()) {
                this.fbc$built = true;
                return null;
            }
            short[] out = new short[4096];
            for (int y = 0; y < 16; y++) {
                for (int z = 0; z < 16; z++) {
                    for (int x = 0; x < 16; x++) {
                        out[(y << 8) | (z << 4) | x] = MetaClassifier.classify(self.getBlockState(x, y, z));
                    }
                }
            }
            this.fbc$meta = out;
            this.fbc$built = true;
            scheduleSolidBits(out);
            return out;
        } catch (Throwable ignored) {
            this.fbc$built = true;
            return null;
        } finally {
            this.fbc$building = false;
        }
    }

    @Override
    public void fbc$invalidate() {
        this.fbc$meta = null;
        this.fbc$solidBits = null;
        this.fbc$built = false;
    }

    /** Worker job: derive the 64-long solid bitmask from the (immutable after publish) meta array. */
    @Unique
    private void scheduleSolidBits(short[] meta) {
        try {
            FbcWorkerPool.submit(() -> {
                long[] bits = new long[64];
                for (int i = 0; i < 4096; i++) {
                    if ((meta[i] & MetaClassifier.FULL_SOLID) != 0) {
                        bits[i >>> 6] |= 1L << (i & 63);
                    }
                }
                this.fbc$solidBits = bits;
            });
        } catch (Throwable ignored) {
            // fail-open: the meta array is still usable directly
        }
    }

    @Inject(method = "setBlockState(IIILnet/minecraft/world/level/block/state/BlockState;)Lnet/minecraft/world/level/block/state/BlockState;", at = @At("RETURN"))
    private void fbc$onSetBlockState(int x, int y, int z, BlockState state, CallbackInfoReturnable<BlockState> cir) {
        try {
            short[] m = this.fbc$meta;
            if (m != null) {
                m[(y << 8) | (z << 4) | x] = MetaClassifier.classify(cir.getReturnValue());
            }
        } catch (Throwable ignored) {
            // fail-open: the cache will be rebuilt on next invalidation
        }
    }
}
