package companionai.entity.goal;

import companionai.entity.CompanionEntity;
import java.util.EnumSet;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;

/**
 * Order execution.
 *
 * <ul>
 *   <li>FOLLOW: escort the owner at a 4-8 block band. Inside 4 blocks the companion stops;
 *       beyond 8 blocks it paths to the owner; beyond 32 blocks it teleports to a standable
 *       spot within 2 blocks of the owner (scans 12 ring candidates, solid floor, both air
 *       blocks free, no fluid) so cliffs and gaps cannot strand it.</li>
 *   <li>GUARD: anchored to the assigned (X, Y, Z) post (the block position at the moment
 *       the guard order was given). It returns to the post when farther than 2.5 blocks and
 *       holds it otherwise, like a guard golem.</li>
 *   <li>HOLD: stops navigation and stays where it is.</li>
 * </ul>
 */
public class CompanionOrderGoal extends Goal {
    public static final double FOLLOW_MIN_DISTANCE = 4.0;
    public static final double FOLLOW_MAX_DISTANCE = 8.0;
    public static final double FOLLOW_TELEPORT_DISTANCE = 32.0;
    public static final double GUARD_RADIUS = 2.5;
    public static final int REPATH_INTERVAL = 10;
    public static final double MOVE_SPEED = 1.05;
    public static final double TELEPORT_RING_RADIUS = 2.0;
    public static final int TELEPORT_CANDIDATES = 12;

    private final CompanionEntity companion;
    private int repathCooldown;

    public CompanionOrderGoal(CompanionEntity companion) {
        this.companion = companion;
        this.setFlags(EnumSet.of(Goal.Flag.MOVE, Goal.Flag.LOOK));
    }

    @Override
    public boolean canUse() {
        return switch (this.companion.getOrder()) {
            case HOLD -> true;
            case GUARD -> this.companion.getGuardAnchor() != null;
            case FOLLOW -> this.companion.getOwnerPlayer() != null;
        };
    }

    @Override
    public boolean canContinueToUse() {
        return this.canUse();
    }

    @Override
    public boolean requiresUpdateEveryTick() {
        // Mob.serverAiStep skips non-running-goal ticks on alternate ticks unless requested;
        // the repath interval is counted in ticks.
        return true;
    }

    @Override
    public void tick() {
        switch (this.companion.getOrder()) {
            case FOLLOW -> this.tickFollow();
            case GUARD -> this.tickGuard();
            case HOLD -> this.companion.getNavigation().stop();
        }
    }

    @Override
    public void stop() {
        this.companion.getNavigation().stop();
    }

    private void tickFollow() {
        Player owner = this.companion.getOwnerPlayer();
        if (owner == null) {
            return;
        }
        if (this.tryBoardOwnersVehicle(owner)) {
            return;
        }
        double distanceSqr = this.companion.distanceToSqr(owner);
        if (distanceSqr > FOLLOW_TELEPORT_DISTANCE * FOLLOW_TELEPORT_DISTANCE) {
            this.tryTeleportNear(owner);
            return;
        }
        if (distanceSqr > FOLLOW_MAX_DISTANCE * FOLLOW_MAX_DISTANCE) {
            if (--this.repathCooldown <= 0) {
                this.repathCooldown = REPATH_INTERVAL;
                this.companion.getNavigation().moveTo(owner, MOVE_SPEED);
            }
        } else if (distanceSqr < FOLLOW_MIN_DISTANCE * FOLLOW_MIN_DISTANCE) {
            this.companion.getNavigation().stop();
        }
    }

    private void tickGuard() {
        BlockPos anchor = this.companion.getGuardAnchor();
        if (anchor == null) {
            return;
        }
        double distanceSqr = this.companion.distanceToSqr(
                anchor.getX() + 0.5, anchor.getY(), anchor.getZ() + 0.5);
        if (distanceSqr > GUARD_RADIUS * GUARD_RADIUS) {
            if (--this.repathCooldown <= 0) {
                this.repathCooldown = REPATH_INTERVAL;
                this.companion.getNavigation().moveTo(
                        anchor.getX() + 0.5, anchor.getY(), anchor.getZ() + 0.5, MOVE_SPEED);
            }
        } else {
            this.companion.getNavigation().stop();
        }
    }

    /**
     * Passenger boarding: if the owner is riding a vehicle, path to it (within 6 blocks) and
     * startRiding into an open seat. Dismounts when the owner is no longer in that vehicle.
     * startRiding returns false when no seat is free (fail-safe, never throws).
     */
    private boolean tryBoardOwnersVehicle(Player owner) {
        net.minecraft.world.entity.Entity vehicle = owner.getVehicle();
        if (vehicle != null && this.companion.getVehicle() == null) {
            double dist = this.companion.distanceToSqr(vehicle);
            if (dist <= 6.0 * 6.0) {
                if (this.companion.startRiding(vehicle)) {
                    this.companion.getNavigation().stop();
                    return true;
                }
                return false;
            }
            if (--this.repathCooldown <= 0) {
                this.repathCooldown = REPATH_INTERVAL;
                this.companion.getNavigation().moveTo(vehicle.getX(), vehicle.getY(), vehicle.getZ(), MOVE_SPEED);
            }
            return true;
        }
        if (vehicle == null && this.companion.getVehicle() != null) {
            this.companion.stopRiding();
        }
        return false;
    }

    private boolean tryTeleportNear(Entity anchor) {
        Level level = this.companion.level();
        BlockPos center = anchor.blockPosition();
        for (int attempt = 0; attempt < TELEPORT_CANDIDATES; attempt++) {
            double angle = (Math.PI * 2.0) * attempt / TELEPORT_CANDIDATES;
            int dx = (int) Math.round(Math.cos(angle) * TELEPORT_RING_RADIUS);
            int dz = (int) Math.round(Math.sin(angle) * TELEPORT_RING_RADIUS);
            BlockPos spot = findStandable(level, center.offset(dx, 0, dz));
            if (spot == null) {
                continue;
            }
            this.companion.getNavigation().stop();
            this.companion.teleportTo(spot.getX() + 0.5, spot.getY(), spot.getZ() + 0.5);
            this.companion.getLookControl().setLookAt(anchor);
            return true;
        }
        return false;
    }

    private static BlockPos findStandable(Level level, BlockPos base) {
        for (int dy = 2; dy >= -3; dy--) {
            BlockPos pos = base.offset(0, dy, 0);
            if (!level.getBlockState(pos).isAir() || !level.getBlockState(pos.above()).isAir()) {
                continue;
            }
            BlockPos below = pos.below();
            if (level.getBlockState(below).isSolidRender(level, below) && level.getFluidState(pos).isEmpty()) {
                return pos;
            }
        }
        return null;
    }
}
