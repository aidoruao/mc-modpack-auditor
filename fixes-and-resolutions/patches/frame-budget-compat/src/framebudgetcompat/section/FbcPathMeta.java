package framebudgetcompat.section;

import java.lang.reflect.Field;
import java.util.Map;
import net.minecraft.world.level.CollisionGetter;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.world.level.pathfinder.PathType;
import net.minecraft.world.level.pathfinder.PathfindingContext;

/**
 * Readers for the v2.0.0 pathfinding fast path (server thread, fail-open).
 *
 * PathfindingContext#getPathTypeFromState(int,int,int) and
 * WalkNodeEvaluator#checkNeighbourBlocks(...) are answered from the 16-bit LevelChunkSection
 * metadata (PathClassifier bits 8-12) for every non-FALLBACK cell; any FALLBACK cell, missing
 * section, non-PathNavigationRegion level, or active Fabric LandPathNodeTypesRegistry override
 * returns null so the caller falls through to the original method unchanged.
 *
 * No live Level/BlockState reference is held here: the meta array is a primitive short[4096]
 * on the section (ordinary server-thread call, same thread as chunk writes).
 */
public final class FbcPathMeta {
    private static final PathType[] TYPES = PathType.values();

    private static final Object FABRIC_NONE = new Object();
    private static final Object FABRIC_UNKNOWN = new Object();
    private static volatile Object fabricState;

    private FbcPathMeta() {
    }

    /**
     * Fabric API (Forgified) injects PathfindingContext#getPathTypeFromState at RETURN and asks
     * LandPathNodeTypesRegistry for a per-block override (NODE_TYPES). If that registry has any
     * entry, or cannot be inspected, the metadata fast path must not bypass it.
     */
    private static boolean fabricOverrideActive() {
        Object state = fabricState;
        if (state == null) {
            state = initFabric();
            fabricState = state;
        }
        if (state == FABRIC_NONE) {
            return false;
        }
        if (state == FABRIC_UNKNOWN) {
            return true;
        }
        try {
            return !((Map<?, ?>) state).isEmpty();
        } catch (Throwable t) {
            return true;
        }
    }

    private static Object initFabric() {
        try {
            Class<?> registry = Class.forName("net.fabricmc.fabric.api.registry.LandPathNodeTypesRegistry", false, FbcPathMeta.class.getClassLoader());
            Field field = registry.getDeclaredField("NODE_TYPES");
            field.setAccessible(true);
            Object value = field.get(null);
            return value instanceof Map<?, ?> ? value : FABRIC_UNKNOWN;
        } catch (ClassNotFoundException | NoClassDefFoundError e) {
            return FABRIC_NONE;
        } catch (Throwable t) {
            return FABRIC_UNKNOWN;
        }
    }

    /** PathType for (x,y,z) from the section metadata, or null to run the original method. */
    public static PathType pathTypeAt(CollisionGetter level, int x, int y, int z) {
        if (level == null || fabricOverrideActive()) {
            return null;
        }
        try {
            if (!(level instanceof FbcRegionAccess access)) {
                return null;
            }
            LevelChunkSection section = access.fbc$sectionAt(x, y, z);
            if (section == null || !(section instanceof FbcSectionMeta meta)) {
                return null;
            }
            short[] cells = meta.fbc$meta();
            if (cells == null) {
                return section.hasOnlyAir() ? PathType.OPEN : null;
            }
            return typeFromCell(cells[((y & 15) << 8) | ((z & 15) << 4) | (x & 15)]);
        } catch (Throwable t) {
            return null;
        }
    }

    private static PathType typeFromCell(short cell) {
        if ((cell & MetaClassifier.FALLBACK) != 0) {
            return null;
        }
        int ord = (cell & MetaClassifier.PATH_MASK) >>> MetaClassifier.PATH_SHIFT;
        if (ord == 0) {
            return PathType.OPEN;
        }
        return ord <= TYPES.length ? TYPES[ord - 1] : null;
    }

    /**
     * Re-implementation of WalkNodeEvaluator#checkNeighbourBlocks for metadata-covered cells.
     * Returns null when any of the 24 queried neighbours is FALLBACK/unknown or the level is not
     * a metadata-covered PathNavigationRegion, so the original method runs instead. For every
     * non-FALLBACK cell the NeoForge adjacency hooks are the vanilla defaults (mod hook overrides
     * are FALLBACK-marked by PathClassifier), which produce the same DANGER_* results as the
     * vanilla PathType switch below.
     */
    public static PathType checkNeighbourBlocks(PathfindingContext context, int x, int y, int z, PathType pathType) {
        if (context == null || fabricOverrideActive()) {
            return null;
        }
        try {
            CollisionGetter level = context.level();
            if (!(level instanceof FbcRegionAccess access)) {
                return null;
            }
            for (int dx = -1; dx <= 1; dx++) {
                for (int dy = -1; dy <= 1; dy++) {
                    for (int dz = -1; dz <= 1; dz++) {
                        if (dx == 0 && dz == 0) {
                            continue;
                        }
                        LevelChunkSection section = access.fbc$sectionAt(x + dx, y + dy, z + dz);
                        if (section == null || !(section instanceof FbcSectionMeta meta)) {
                            return null;
                        }
                        short[] cells = meta.fbc$meta();
                        if (cells == null) {
                            if (!section.hasOnlyAir()) {
                                return null;
                            }
                            continue; // all air -> OPEN, no hazard
                        }
                        short cell = cells[(((y + dy) & 15) << 8) | (((z + dz) & 15) << 4) | ((x + dx) & 15)];
                        PathType type = typeFromCell(cell);
                        if (type == null) {
                            return null;
                        }
                        if (type == PathType.DAMAGE_OTHER) {
                            return PathType.DANGER_OTHER;
                        }
                        if (type == PathType.DAMAGE_FIRE || type == PathType.LAVA) {
                            return PathType.DANGER_FIRE;
                        }
                        if (type == PathType.WATER) {
                            return PathType.WATER_BORDER;
                        }
                        if (type == PathType.DAMAGE_CAUTIOUS) {
                            return PathType.DAMAGE_CAUTIOUS;
                        }
                    }
                }
            }
            return pathType;
        } catch (Throwable t) {
            return null;
        }
    }
}
