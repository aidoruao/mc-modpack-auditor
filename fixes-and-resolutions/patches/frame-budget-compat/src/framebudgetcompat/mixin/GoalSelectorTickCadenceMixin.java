package framebudgetcompat.mixin;

import net.minecraft.world.entity.ai.goal.GoalSelector;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * GoalSelector#tick on every 2nd call (fail-open, Level 3 bridge). v1.8.0.
 *
 * Post-v1.7.0 profile 06:04:00 (server thread): Spore subtree 15.67 ms/tick (Infected#aiStep
 * 5.13), whole-server GoalSelector#tick 1.70 ms/tick at 05:00:44 with the Spore share inside
 * Infected#aiStep/Proto#aiStep; goal re-evaluation (WrappedGoal#canUse / canContinueToUse /
 * tickRunningGoals) costs per call and every goal's canUse is re-run on every tick.
 * GoalSelector has no back-reference to its mob, so the 1-in-2 cadence applies to every
 * GoalSelector instance (all mobs): a mob's goals are re-evaluated at 10 Hz instead of 20 Hz,
 * while goal.tick() on running goals also runs every 2nd tick (tickRunningGoals is called from
 * tick()). Fail-open: any Throwable runs the original tick.
 */
@Mixin(value = GoalSelector.class, remap = false)
public abstract class GoalSelectorTickCadenceMixin {
    @Unique
    private long fbc$gsCalls;

    @Inject(method = "tick()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$cadence(CallbackInfo ci) {
        try {
            if ((this.fbc$gsCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
