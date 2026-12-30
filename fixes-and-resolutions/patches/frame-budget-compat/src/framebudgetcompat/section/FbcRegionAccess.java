package framebudgetcompat.section;

/**
 * Implemented on net.minecraft.world.level.PathNavigationRegion by
 * PathNavigationRegionAccessMixin: direct access to the region's ChunkAccess[][] grid without
 * allocating an EmptyLevelChunk for out-of-region/missing chunks.
 */
public interface FbcRegionAccess {
    /** Returns the LevelChunkSection containing (x, y, z), or null when it is not in the region. */
    net.minecraft.world.level.chunk.LevelChunkSection fbc$sectionAt(int x, int y, int z);
}
