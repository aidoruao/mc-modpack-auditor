package companionai.entity.goal;

import companionai.entity.CompanionEntity;
import companionai.entity.ThreatClassifier;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.level.Level;

/**
 * Engages hostiles within 16 blocks using the equipped main-hand weapon (Mob.doHurtTarget,
 * i.e. ATTACK_DAMAGE 3.0 plus any weapon attribute modifiers).
 *
 * <p>Target selection: vanilla Monster / Enemy plus namespace threats (spore, born_in_chaos*,
 * the_obsessed), nearest first with spore-prefixed entities sorted ahead of everything else.
 * Candidates standing in fluid or beneath an overhang (3+ solid blocks in the column 2..6
 * blocks above the target, a blockcollapse-risk heuristic) are skipped, and the goal stops if
 * its target moves into such a spot. Combat yields whenever HP is below 50% so
 * {@link HardcoreSelfPreservationGoal} preempts.
 */
public class CompanionCombatGoal extends Goal {
    public static final double ENGAGE_RADIUS = 16.0;
    public static final double ATTACK_REACH = 2.5;
    public static final int ATTACK_COOLDOWN_TICKS = 20;
    public static final int REPATH_INTERVAL = 10;
    public static final float HEALTH_FLOOR_FRACTION = 0.5F;
    public static final int OVERHANG_BLOCKS = 3;
    public static final int OVERHANG_SCAN_HEIGHT = 6;
    /** Melee engages one hostile at a time; 2+ hostiles inside this radius is a retreat. */
    public static final int MAX_MELEE_HOSTILES = 1;
    /** Any hostile the companion can see counts: 8 hostiles at 8-16 blocks killed it 18:47:21. */
    public static final double OUTNUMBER_RADIUS = ENGAGE_RADIUS;

    private final CompanionEntity companion;
    private LivingEntity target;
    private int attackCooldown;
    private int repathCooldown;

    public CompanionCombatGoal(CompanionEntity companion) {
        this.companion = companion;
        this.setFlags(EnumSet.of(Goal.Flag.MOVE, Goal.Flag.LOOK, Goal.Flag.TARGET));
    }

    @Override
    public boolean canUse() {
        if (!CompanionEntity.isWeapon(this.companion.getMainHandItem())) {
            // Veteran rule: no unarmed melee. Bare hands deal 3.0 vs 6.88 per zombie hit, and
            // the first bare-handed hit is what makes a vanilla zombie retaliate
            // (Zombie registers HurtByTargetGoal; it does not target companions on its own).
            return false;
        }
        if (this.companion.getHealth() < this.companion.getMaxHealth() * HEALTH_FLOOR_FRACTION) {
            return false;
        }
        if (this.companion.level().getGameTime() < this.companion.getCalmUntilTick()) {
            return false;
        }
        if (ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, OUTNUMBER_RADIUS).size()
                > MAX_MELEE_HOSTILES) {
            // Outnumbered: do not walk into a group. Self-preservation handles the retreat.
            return false;
        }
        this.target = this.findTarget();
        return this.target != null;
    }

    /** Gate reason for [AI_COMPANION] diagnostics; never throws. */
    public String gateReason() {
        if (!CompanionEntity.isWeapon(this.companion.getMainHandItem())) {
            return "UNARMED";
        }
        if (this.companion.getHealth() < this.companion.getMaxHealth() * HEALTH_FLOOR_FRACTION) {
            return "LOW_HP";
        }
        if (this.companion.level().getGameTime() < this.companion.getCalmUntilTick()) {
            return "CALM_TIMER";
        }
        int n = ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, OUTNUMBER_RADIUS).size();
        if (n > MAX_MELEE_HOSTILES) {
            return "OUTNUMBERED(" + n + ")";
        }
        return this.findTarget() == null ? "NO_TARGET" : "OK";
    }

    @Override
    public boolean canContinueToUse() {
        if (this.target == null || !this.target.isAlive() || this.target.isDeadOrDying()) {
            return false;
        }
        double leash = ENGAGE_RADIUS + 2.0;
        if (this.companion.distanceToSqr(this.target) > leash * leash) {
            return false;
        }
        if (ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, OUTNUMBER_RADIUS).size()
                > MAX_MELEE_HOSTILES) {
            return false;
        }
        return !this.isHazardous(this.target);
    }

    @Override
    public boolean requiresUpdateEveryTick() {
        // Mob.serverAiStep ticks running goals only every other tick unless requested;
        // the attack cooldown and repath interval are counted in ticks.
        return true;
    }

    @Override
    public void start() {
        this.attackCooldown = 0;
        this.repathCooldown = 0;
        this.companion.setTarget(this.target);
    }

    @Override
    public void tick() {
        if (this.target == null) {
            return;
        }
        this.companion.getLookControl().setLookAt(this.target, 30.0F, 30.0F);
        if (this.attackCooldown > 0) {
            --this.attackCooldown;
        }
        double distanceSqr = this.companion.distanceToSqr(this.target);
        if (distanceSqr <= ATTACK_REACH * ATTACK_REACH) {
            this.companion.getNavigation().stop();
            if (this.attackCooldown <= 0) {
                this.companion.swing(InteractionHand.MAIN_HAND, true);
                this.companion.doHurtTarget(this.target);
                this.attackCooldown = ATTACK_COOLDOWN_TICKS;
            }
        } else if (--this.repathCooldown <= 0) {
            this.repathCooldown = REPATH_INTERVAL;
            this.companion.getNavigation().moveTo(this.target, 1.05);
        }
    }

    @Override
    public void stop() {
        this.companion.setTarget(null);
        this.target = null;
        this.companion.getNavigation().stop();
    }

    private LivingEntity findTarget() {
        List<LivingEntity> candidates = new ArrayList<>();
        for (LivingEntity candidate : this.companion.level().getEntitiesOfClass(
                LivingEntity.class,
                this.companion.getBoundingBox().inflate(ENGAGE_RADIUS),
                entity -> ThreatClassifier.isHostile(entity)
                        && entity.distanceToSqr(this.companion) <= ENGAGE_RADIUS * ENGAGE_RADIUS)) {
            if (!this.isHazardous(candidate)) {
                candidates.add(candidate);
            }
        }
        if (candidates.isEmpty()) {
            return null;
        }
        candidates.sort(Comparator.<LivingEntity>comparingInt(entity -> ThreatClassifier.isSpore(entity) ? 0 : 1)
                .thenComparingDouble(this.companion::distanceToSqr)
                .thenComparingInt(LivingEntity::getId));
        return candidates.get(0);
    }

    /**
     * Fluid hazard: target or companion standing in fluid. Overhang hazard (blockcollapse):
     * 3+ solid blocks in the column 2..6 blocks above the target's feet.
     */
    private boolean isHazardous(LivingEntity entity) {
        Level level = this.companion.level();
        BlockPos pos = entity.blockPosition();
        if (!level.getFluidState(pos).isEmpty()
                || !level.getFluidState(pos.above()).isEmpty()
                || !level.getFluidState(this.companion.blockPosition()).isEmpty()) {
            return true;
        }
        int overhead = 0;
        for (int dy = 2; dy <= OVERHANG_SCAN_HEIGHT; dy++) {
            BlockPos above = pos.above(dy);
            if (level.getBlockState(above).isSolidRender(level, above)) {
                overhead++;
            }
        }
        return overhead >= OVERHANG_BLOCKS;
    }
}
