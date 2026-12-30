package framebudgetcompat.vettura;

import framebudgetcompat.section.FbcWorkerPool;
import framebudgetcompat.section.MetaClassifier;
import java.util.concurrent.ConcurrentHashMap;

/**
 * v2.1.0: off-thread occupancy slice for Vettura's OccupancyGrid (dynamic-light occluder grid).
 *
 * Spark profile 2026-12-30 16:14:11 (12A_BENCH, v2.0.1): DynamicLights#stage 1.225 ms/tick,
 * OccupancyGrid#update 1.138 of it, OccupancyGrid#build 1.118 (self 1.028) - the 4096-cell
 * LevelChunkSection scan (getBlockState + isAir + value() + ByteBuffer.put) runs on the render
 * thread inside the 1 ms budget loop of update().
 *
 * Same one-frame snapshot pattern as CelestechSkyAsync: the render thread keeps its
 * LevelChunkSection meta (short[4096], FbcSectionMeta, dirty-on-write) as the immutable-ish
 * primitive snapshot; a worker job turns it into a 4096-byte "kind" array
 * (0 = air -> 0, 1 = full solid -> 255, 2 = FALLBACK cell -> live value() on the render thread).
 * The render thread never reads a live Level/BlockState off-thread: the worker only receives
 * the short[4096] meta array and primitives.
 *
 * The result is validated against FbcSectionMeta#fbc$version() (bumped on every meta build,
 * single-cell write and invalidate) before use; a stale result is discarded and resubmitted.
 */
public final class FbcVetturaGrid {
    /** Worker result: kind[] per buffer index (0 air, 1 solid, 2 fallback); null kind = failed. */
    public static final class Result {
        public final byte[] kind;
        public final int version;

        Result(byte[] kind, int version) {
            this.kind = kind;
            this.version = version;
        }
    }

    private static final int MAX_READY = 4096;
    private static final ConcurrentHashMap<Long, Result> READY = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<Long, Integer> IN_FLIGHT = new ConcurrentHashMap<>();

    /** Kind array of the build() call in progress on the render thread (single thread). */
    private static volatile byte[] current;

    private FbcVetturaGrid() {
    }

    public static byte[] current() {
        return current;
    }

    public static void setCurrent(byte[] kind) {
        current = kind;
    }

    public static void clearCurrent() {
        current = null;
    }

    public static Iterable<Long> readyKeys() {
        return READY.keySet();
    }

    /** Removes and returns the worker result for key, or null. */
    public static Result take(long key) {
        return READY.remove(key);
    }

    public static void discard(long key) {
        READY.remove(key);
    }

    /**
     * Submits a worker job that converts the section meta (short[4096]) into the occupancy
     * kind array. Deduplicated per (key, version). Never throws.
     */
    public static void submit(long key, short[] meta, int version, boolean flat) {
        try {
            if (meta == null || meta.length < 4096) {
                return;
            }
            Integer prev = IN_FLIGHT.put(key, version);
            if (prev != null && prev == version) {
                return; // same version already in flight
            }
            FbcWorkerPool.submit(() -> {
                try {
                    byte[] kind = new byte[4096];
                    for (int i = 0; i < 4096; i++) {
                        int x;
                        int y;
                        int z;
                        if (flat) {
                            x = (i >> 4) & 15;
                            y = (i >> 8) & 15;
                            z = i & 15;
                        } else {
                            x = i & 15;
                            y = (i >> 4) & 15;
                            z = i >> 8;
                        }
                        short cell = meta[(y << 8) | (z << 4) | x];
                        if (cell == 0) {
                            kind[i] = 0; // air
                        } else if ((cell & MetaClassifier.FALLBACK) == 0
                                && (cell & MetaClassifier.FULL_SOLID) != 0) {
                            kind[i] = 1; // full solid -> value() = 255
                        } else {
                            kind[i] = 2; // fallback -> live value() on the render thread
                        }
                    }
                    if (READY.size() >= MAX_READY) {
                        READY.clear();
                    }
                    READY.put(key, new Result(kind, version));
                } catch (Throwable t) {
                    READY.put(key, new Result(null, version));
                } finally {
                    IN_FLIGHT.remove(key, version);
                }
            });
        } catch (Throwable ignored) {
            // fail-open: if the pool refuses the task the original build() path remains
        }
    }
}
