package framebudgetcompat.section;

/**
 * Implemented on net.minecraft.world.level.chunk.LevelChunkSection by
 * LevelChunkSectionMetaMixin: the lazy 16-bit dirty-on-write cell cache (short[4096]).
 * Bit layout per cell: 0 full/occluding solid, 1 collision non-empty, 2 liquid, 3-6 light
 * emission (0-15), 7 needsLiveFallback (shape/block-entity dependent).
 */
public interface FbcSectionMeta {
    /** Builds (lazily, main thread) and returns the 4096-cell array, or null for an all-air section. */
    short[] fbc$meta();

    /** Drops the cache; the next fbc$meta() rebuilds. */
    void fbc$invalidate();

    /**
     * Monotonic counter bumped on every meta build, single-cell write and invalidate. v2.1.0:
     * lets the Vettura occupancy worker result be checked against the section it was computed
     * from (a result computed from an older version is discarded and resubmitted).
     */
    int fbc$version();
}
