package companionai.entity.goal;

import companionai.entity.CompanionEntity;
import companionai.entity.ThreatClassifier;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.food.FoodProperties;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.ShieldItem;
import net.minecraft.world.level.Level;
import net.minecraft.world.phys.Vec3;

/**
 * Highest-priority cold-start reflex (goal priority 0).
 *
 * <p>Active when HP drops below 10.0 (50% of the 20.0 max) or danger is high (2+ hostiles
 * within 6 blocks, or any hostile within 3 blocks). While active it:
 * <ul>
 *   <li>raises the off-hand shield (startUsingItem on OFF_HAND when a ShieldItem is held),</li>
 *   <li>eats edible food from the internal 27-slot inventory (heals by the food's nutrition;
 *       vanilla LivingEntity.eat does not heal mobs, only players) with a 40-tick cooldown,</li>
 *   <li>retreats toward the owner (within 48 blocks) or the nearest allied lategamegolems
 *       entity (within 24 blocks), picking whichever candidate is farther from the nearest
 *       hostile; with neither available it steps 6 blocks directly away from the threat.</li>
 * </ul>
 */
public class HardcoreSelfPreservationGoal extends Goal {
    public static final float HEALTH_THRESHOLD = 10.0F;
    public static final double DANGER_RADIUS = 6.0;
    public static final int DANGER_HOSTILE_COUNT = 2;
    public static final double CLOSE_DANGER_RADIUS = 1.8;
    /** Hysteresis: stay in retreat until fewer than 2 hostiles remain inside this radius. */
    public static final double SAFE_RADIUS = 12.0;
    /** Unarmed: any hostile inside this radius triggers retreat on sight. */
    public static final double UNARMED_SIGHT_RADIUS = 16.0;
    /** Unarmed hysteresis: stay in retreat until no hostile is inside this larger radius. */
    public static final double UNARMED_SAFE_RADIUS = 24.0;
    public static final double RETREAT_STEP = 12.0;
    /** Candidate spot must beat current safety (squared distance) by this margin. */
    public static final double SAFETY_MARGIN_SQR = 4.0;
    public static final double ALLY_SEARCH_RADIUS = 24.0;
    public static final double OWNER_SEARCH_RADIUS = 48.0;
    public static final int EAT_COOLDOWN_TICKS = 40;
    public static final float EAT_HEALTH_FRACTION = 0.75F;
    public static final double RETREAT_SPEED = 1.15;
    public static final int REPATH_INTERVAL = 20;
    /** Calm window after a retreat ends before combat may re-engage (ticks). */
    public static final int CALM_TICKS = 60;

    private final CompanionEntity companion;
    private int eatCooldown;
    private int repathCooldown;
    private Vec3 retreatTarget;
    private boolean retreating;

    public HardcoreSelfPreservationGoal(CompanionEntity companion) {
        this.companion = companion;
        this.setFlags(EnumSet.of(Goal.Flag.MOVE, Goal.Flag.LOOK));
    }

    @Override
    public boolean canUse() {
        // Veteran rule: never trade blows unarmed. Bare-handed combat lost 20 HP in 3 s to one
        // zombie (5.83-6.88 per hit, logs 16:54 and 17:38), so an unarmed companion flees on
        // sight (UNARMED_SIGHT_RADIUS), not at 1.8 blocks. Armed: HP < 50 % or 2+ hostiles
        // inside 6 blocks. A lone hostile while armed is left to the combat goal.
        if (this.isDangerHigh()) {
            return true;
        }
        // Low HP alone is NOT a flee trigger: at hp 0.4 with zero hostiles within 16 the
        // unconditional health branch held the priority-0 MOVE+LOOK latch from 01:23:25 and
        // starved CompanionWorkGoal/CompanionOrderGoal for the whole 01:19-01:26 run
        // (0 planner loaded, 0 gathered). Low HP only matters while a hostile is present.
        return this.companion.getHealth() < HEALTH_THRESHOLD && this.hasNearbyHostile();
    }

    @Override
    public boolean canContinueToUse() {
        // Hysteresis: once committed to fleeing, keep fleeing until the threat is actually
        // gone. Low HP keeps the latch only while a hostile is still within sense range, so a
        // wounded companion with a clear field releases the goal and can work/eat.
        if (!this.retreating) {
            return false;
        }
        if (!this.isSafe()) {
            return true;
        }
        return this.companion.getHealth() < HEALTH_THRESHOLD && this.hasNearbyHostile();
    }

    /** Any hostile within the current sense radius (16 unarmed, SAFE_RADIUS armed). */
    private boolean hasNearbyHostile() {
        double radius = this.isArmed() ? SAFE_RADIUS : UNARMED_SIGHT_RADIUS;
        return !ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, radius).isEmpty();
    }

    /** Gate reason for [AI_COMPANION] diagnostics; never throws. */
    public String gateReason() {
        if (this.retreating) {
            return "RETREATING";
        }
        if (this.isDangerHigh()) {
            return "DANGER";
        }
        if (this.companion.getHealth() < HEALTH_THRESHOLD) {
            return this.hasNearbyHostile() ? "LOW_HP_HOSTILE" : "LOW_HP_NO_HOSTILE";
        }
        return "OK";
    }

    /**
     * Mob.serverAiStep ticks running goals only every other tick unless the goal asks for
     * every tick (verified with javap on client-1.21.1: serverAiStep calls
     * GoalSelector.tickRunningGoals(false) on alternating ticks, and tickRunningGoals(false)
     * skips goals whose requiresUpdateEveryTick() is false). The cooldowns and repath
     * counters here are written in ticks, so this goal needs every-tick updates.
     */
    @Override
    public boolean requiresUpdateEveryTick() {
        return true;
    }

    @Override
    public void start() {
        this.eatCooldown = 0;
        this.repathCooldown = 0;
        this.retreating = true;
        this.raiseShield();
        companionai.CompanionAiMod.LOGGER.info(
                "companion-ai: retreat start (hp={}, armed={}, hostiles16={})",
                String.format(java.util.Locale.ROOT, "%.1f", this.companion.getHealth()),
                this.isArmed(),
                ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, UNARMED_SIGHT_RADIUS).size());
    }

    @Override
    public void tick() {
        this.raiseShield();
        if (this.eatCooldown > 0) {
            --this.eatCooldown;
        }
        if (this.eatCooldown <= 0
                && this.companion.getHealth() < this.companion.getMaxHealth() * EAT_HEALTH_FRACTION
                && this.consumeFood()) {
            this.eatCooldown = EAT_COOLDOWN_TICKS;
        }
        if (--this.repathCooldown <= 0) {
            this.repathCooldown = REPATH_INTERVAL;
            this.retreatTarget = this.pickRetreatTarget();
            if (this.retreatTarget != null) {
                this.companion.getNavigation().moveTo(
                        this.retreatTarget.x, this.retreatTarget.y, this.retreatTarget.z, RETREAT_SPEED);
            }
        }
    }

    @Override
    public void stop() {
        this.companion.stopUsingItem();
        this.retreatTarget = null;
        this.retreating = false;
        this.companion.setCalmUntilTick(this.companion.level().getGameTime() + CALM_TICKS);
        companionai.CompanionAiMod.LOGGER.info(
                "companion-ai: retreat end (hp={})",
                String.format(java.util.Locale.ROOT, "%.1f", this.companion.getHealth()));
    }

    /** True when it is safe to leave retreat mode. */
    private boolean isSafe() {
        if (!this.isArmed()) {
            // Hysteresis: exit only beyond UNARMED_SAFE_RADIUS. With the same 16-block radius
            // for trigger and exit, the 18:03-18:05 run logged 29 one-second retreat pulses
            // (start -> end 0.2-0.3 s apart) as it stepped out and walked back in.
            return ThreatClassifier.nearbyHostiles(
                    this.companion.level(), this.companion, UNARMED_SAFE_RADIUS).isEmpty();
        }
        List<LivingEntity> hostiles =
                ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, SAFE_RADIUS);
        return hostiles.size() < DANGER_HOSTILE_COUNT;
    }

    private boolean isDangerHigh() {
        if (!this.isArmed()) {
            return !ThreatClassifier.nearbyHostiles(
                    this.companion.level(), this.companion, UNARMED_SIGHT_RADIUS).isEmpty();
        }
        List<LivingEntity> hostiles =
                ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, DANGER_RADIUS);
        return hostiles.size() >= DANGER_HOSTILE_COUNT;
    }

    private boolean isArmed() {
        return CompanionEntity.isWeapon(this.companion.getMainHandItem());
    }

    private void raiseShield() {
        if (!(this.companion.getOffhandItem().getItem() instanceof ShieldItem)) {
            return;
        }
        if (!this.companion.isUsingItem()) {
            this.companion.startUsingItem(InteractionHand.OFF_HAND);
        }
    }

    /**
     * Consumes one edible item from the companion's container. Uses ItemStack.finishUsingItem
     * (which runs LivingEntity.eat: sound, possible effects, shrink by one) and then heals by
     * the food's nutrition, because vanilla LivingEntity.eat does not restore mob health.
     */
    private boolean consumeFood() {
        SimpleContainer inventory = this.companion.getCompanionInventory();
        for (int i = 0; i < inventory.getContainerSize(); i++) {
            ItemStack stack = inventory.getItem(i);
            if (stack.isEmpty()) {
                continue;
            }
            FoodProperties food = stack.getFoodProperties(this.companion);
            if (food == null) {
                continue;
            }
            ItemStack remainder = stack.finishUsingItem(this.companion.level(), this.companion);
            inventory.setItem(i, remainder);
            this.companion.heal(food.nutrition());
            return true;
        }
        return false;
    }

    private Vec3 pickRetreatTarget() {
        Level level = this.companion.level();
        List<LivingEntity> hostiles =
                ThreatClassifier.nearbyHostiles(level, this.companion, SAFE_RADIUS * 2.0);
        if (hostiles.isEmpty()) {
            Player owner = this.companion.getOwnerPlayer();
            if (owner != null
                    && this.companion.distanceToSqr(owner) <= OWNER_SEARCH_RADIUS * OWNER_SEARCH_RADIUS) {
                return owner.position();
            }
            return null;
        }
        Vec3 companionPos = this.companion.position();
        Vec3 threatPos = hostiles.get(0).position();
        // The spot we run to must be meaningfully farther from every hostile than where we
        // already stand. Previously the owner position won whenever it merely existed, so a
        // companion standing next to its owner "retreated" to its own feet and stood still
        // while zombies killed it (16:54:50 and 16:56:38 logs, 2026-12-29).
        double companionSafety = closestHostileDistanceSqr(companionPos, hostiles);
        double bestScore = companionSafety + SAFETY_MARGIN_SQR;
        Vec3 best = null;
        Player owner = this.companion.getOwnerPlayer();
        if (owner != null
                && this.companion.distanceToSqr(owner) <= OWNER_SEARCH_RADIUS * OWNER_SEARCH_RADIUS) {
            double score = closestHostileDistanceSqr(owner.position(), hostiles);
            if (score > bestScore) {
                bestScore = score;
                best = owner.position();
            }
        }
        LivingEntity golem = this.findNearestGolemAlly();
        if (golem != null) {
            double score = closestHostileDistanceSqr(golem.position(), hostiles);
            if (score > bestScore) {
                bestScore = score;
                best = golem.position();
            }
        }
        if (best != null) {
            return best;
        }
        // No safer anchor: sample 8 horizontal directions at RETREAT_STEP and take the
        // passable point whose closest hostile is farthest away (deterministic tie-break by
        // direction index).
        double bestDirScore = Double.NEGATIVE_INFINITY;
        Vec3 chosen = null;
        for (int i = 0; i < 8; i++) {
            double angle = (Math.PI / 4.0) * i;
            Vec3 candidate = new Vec3(
                    companionPos.x + Math.cos(angle) * RETREAT_STEP,
                    companionPos.y,
                    companionPos.z + Math.sin(angle) * RETREAT_STEP);
            if (!isStandable(level, candidate)) {
                continue;
            }
            double score = closestHostileDistanceSqr(candidate, hostiles);
            if (score > bestDirScore + 1.0E-6) {
                bestDirScore = score;
                chosen = candidate;
            }
        }
        if (chosen != null) {
            return chosen;
        }
        Vec3 away = companionPos.subtract(threatPos);
        Vec3 flat = new Vec3(away.x, 0.0, away.z);
        if (flat.lengthSqr() < 1.0E-4) {
            flat = new Vec3(1.0, 0.0, 0.0);
        } else {
            flat = flat.normalize();
        }
        return companionPos.add(flat.scale(RETREAT_STEP));
    }

    private static double closestHostileDistanceSqr(Vec3 point, List<LivingEntity> hostiles) {
        double min = Double.POSITIVE_INFINITY;
        for (LivingEntity hostile : hostiles) {
            double d = point.distanceToSqr(hostile.position());
            if (d < min) {
                min = d;
            }
        }
        return min;
    }

    /** Loose walkability check for a candidate retreat spot (passable air, solid floor, no fluid). */
    private static boolean isStandable(Level level, Vec3 point) {
        net.minecraft.core.BlockPos pos = net.minecraft.core.BlockPos.containing(point);
        net.minecraft.world.level.block.state.BlockState here = level.getBlockState(pos);
        net.minecraft.world.level.block.state.BlockState above = level.getBlockState(pos.above());
        net.minecraft.world.level.block.state.BlockState below = level.getBlockState(pos.below());
        if (!level.getFluidState(pos).isEmpty() || !level.getFluidState(pos.above()).isEmpty()) {
            return false;
        }
        return here.isAir() && above.isAir() && below.isSolidRender(level, pos.below());
    }

    private LivingEntity findNearestGolemAlly() {
        List<LivingEntity> allies = this.companion.level().getEntitiesOfClass(
                LivingEntity.class,
                this.companion.getBoundingBox().inflate(ALLY_SEARCH_RADIUS),
                candidate -> candidate.isAlive()
                        && ThreatClassifier.isGolemAlly(candidate)
                        && candidate.distanceToSqr(this.companion)
                                <= ALLY_SEARCH_RADIUS * ALLY_SEARCH_RADIUS);
        allies.sort(Comparator.<LivingEntity>comparingDouble(e -> this.companion.distanceToSqr(e)).thenComparingInt(LivingEntity::getId));
        return allies.isEmpty() ? null : allies.get(0);
    }
}
