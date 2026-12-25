package sporepaththrottle.mixin;

import java.util.Set;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.ai.navigation.PathNavigation;
import net.minecraft.world.level.pathfinder.Path;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Spore path throttle, injected at HEAD of
 * PathNavigation.createPath(Set&lt;BlockPos&gt;, int, boolean, int, float)
 * (descriptor verified with javap on client-1.21.1-20240808.144430-srg.jar:
 * (Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;).
 *
 * Vanilla already returns the current path when the requested target SET contains the exact
 * targetPos of the running path. Spore's goals (CustomMeleeAttackGoal recalculates every
 * 4-10 ticks, FollowOthersGoal every 20 ticks) usually ask for a target that has only moved a
 * little since the last search, and a full WalkNodeEvaluator#checkNeighbourBlocks sweep runs
 * even though the path in hand is still valid and almost on target.
 *
 * Rule (only for mobs whose class is in com.Harbinger.Spore.*):
 *   if the navigation holds a path that is not done, that path was installed fewer than
 *   10 navigation ticks ago, and ANY requested target block position is within 2.0 blocks
 *   (distSqr <= 4.0) of the path's target, return the existing path immediately.
 *
 * Nothing else changes: aggro ranges, attack goals, spawn/despawn caps and the pathfinder
 * itself are untouched. On any exception the throttle fails open (vanilla createPath runs).
 */
@Mixin(PathNavigation.class)
public abstract class PathNavigationReuseMixin {
    private static final Logger LOGGER = LoggerFactory.getLogger("spore-path-throttle");

    /** Target drift allowed for reuse: 2.0 blocks, squared. */
    private static final double SPT_MAX_TARGET_DRIFT_SQR = 4.0;

    /** A path installed fewer than this many navigation ticks ago may be reused. */
    private static final int SPT_MAX_PATH_AGE_TICKS = 10;

    @Shadow
    protected Mob mob;

    @Shadow
    protected Path path;

    @Shadow
    protected int tick;

    /** tick + 1 at the moment the currently held path was installed; 0 = unknown (never throttle). */
    @Unique
    private int spt$pathStamp;

    @Unique
    private int spt$reuseCount;

    @Unique
    private boolean spt$reuseLogged;

    @Inject(
            method = "createPath(Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;",
            at = @At("HEAD"),
            cancellable = true)
    private void spt$reuseFreshNearbyPath(
            Set<BlockPos> targets,
            int accuracy,
            boolean above,
            int reachRange,
            float maxRange,
            CallbackInfoReturnable<Path> cir) {
        try {
            Path current = this.path;
            if (current == null || current.isDone()) {
                return;
            }
            if (this.spt$pathStamp == 0) {
                return;
            }
            int age = (this.tick + 1) - this.spt$pathStamp;
            if (age < 0 || age >= SPT_MAX_PATH_AGE_TICKS) {
                return;
            }
            if (targets == null || targets.isEmpty()) {
                return;
            }
            Mob self = this.mob;
            if (self == null || !self.getClass().getName().startsWith("com.Harbinger.Spore.")) {
                return;
            }
            BlockPos existing = current.getTarget();
            if (existing == null) {
                return;
            }
            for (BlockPos requested : targets) {
                if (requested == null) {
                    continue;
                }
                if (existing.distSqr(requested) <= SPT_MAX_TARGET_DRIFT_SQR) {
                    this.spt$reuseCount += 1;
                    if (!this.spt$reuseLogged) {
                        this.spt$reuseLogged = true;
                        LOGGER.info(
                                "spore-path-throttle: reusing path (age={} ticks, target={} vs requested within 2.0 blocks, mob={})",
                                age,
                                existing,
                                self.getClass().getName());
                    }
                    cir.setReturnValue(current);
                    return;
                }
            }
        } catch (Throwable t) {
            // Fail open: a throttling error must never stop vanilla pathfinding.
            LOGGER.warn("spore-path-throttle: reuse check failed: {}", t.toString());
        }
    }

    /**
     * Stamp the tick at which a new path becomes the navigation's current path.
     * Mirrors the assignment condition in PathNavigation#moveTo(Path, double):
     * the target assigns when `path == null || !newPath.sameAs(path)`.
     */
    @Inject(method = "moveTo(Lnet/minecraft/world/level/pathfinder/Path;D)Z", at = @At("HEAD"))
    private void spt$stampInstalledPath(Path newPath, double speed, CallbackInfoReturnable<Boolean> cir) {
        try {
            if (newPath == null) {
                return;
            }
            Path current = this.path;
            if (current == null || !newPath.sameAs(current)) {
                this.spt$pathStamp = this.tick + 1;
            }
        } catch (Throwable t) {
            this.spt$pathStamp = 0;
        }
    }
}
