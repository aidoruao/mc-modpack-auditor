package framebudgetcompat.mixin;

import framebudgetcompat.section.FbcRegionAccess;
import net.minecraft.world.level.PathNavigationRegion;
import net.minecraft.world.level.chunk.ChunkAccess;
import net.minecraft.world.level.chunk.LevelChunkSection;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;

/**
 * v2.0.0: expose PathNavigationRegion's ChunkAccess[][] grid to FbcPathMeta without going
 * through PathNavigationRegion#getChunk, which allocates a new EmptyLevelChunk for every
 * out-of-region or not-yet-loaded chunk (javap: PathNavigationRegion#getChunk(II) offset 45).
 * Fields centerX, centerZ and chunks are declared on PathNavigationRegion (verified with javap
 * on client-1.21.1-20240808.144430-srg.jar). Read-only accessor; any out-of-range/absent chunk
 * returns null so FbcPathMeta falls back to the original method.
 */
@Mixin(value = PathNavigationRegion.class, remap = false)
public abstract class PathNavigationRegionAccessMixin implements FbcRegionAccess {
    @Shadow
    private int centerX;

    @Shadow
    private int centerZ;

    @Shadow
    private ChunkAccess[][] chunks;

    @Override
    public LevelChunkSection fbc$sectionAt(int x, int y, int z) {
        int i = (x >> 4) - this.centerX;
        int j = (z >> 4) - this.centerZ;
        ChunkAccess[][] grid = this.chunks;
        if (grid == null || i < 0 || i >= grid.length) {
            return null;
        }
        ChunkAccess[] column = grid[i];
        if (column == null || j < 0 || j >= column.length) {
            return null;
        }
        ChunkAccess chunk = column[j];
        if (chunk == null) {
            return null;
        }
        int sectionIndex = (y >> 4) - (((net.minecraft.world.level.LevelHeightAccessor) (Object) this).getMinBuildHeight() >> 4);
        if (sectionIndex < 0 || sectionIndex >= chunk.getSectionsCount()) {
            return null;
        }
        return chunk.getSection(sectionIndex);
    }
}
