package companionai.entity;

import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.ai.navigation.GroundPathNavigation;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.pathfinder.PathFinder;

/**
 * Ground navigation with a hard visited-node ceiling of 512.
 *
 * PathNavigation constructs its PathFinder with floor(followRange * 16) as the node budget
 * (verified with javap on client-1.21.1-20240808.144430-srg.jar: PathNavigation.&lt;init&gt;
 * calls createPathFinder(floor(FOLLOW_RANGE * 16.0))). The companion's FOLLOW_RANGE attribute
 * is 32.0, so the vanilla budget is already 512; this subclass clamps the argument anyway so
 * no large follow-range attribute or modifier can push an A* search past 512 nodes.
 */
public final class BoundedGroundPathNavigation extends GroundPathNavigation {
    public static final int MAX_VISITED_NODES = 512;

    public BoundedGroundPathNavigation(Mob mob, Level level) {
        super(mob, level);
    }

    @Override
    protected PathFinder createPathFinder(int maxVisitedNodes) {
        int bounded = Math.max(1, Math.min(maxVisitedNodes, MAX_VISITED_NODES));
        return super.createPathFinder(bounded);
    }
}
