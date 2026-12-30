package framebudgetcompat.mixin;

import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.material.Fluid;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Per-server-tick governor for scheduled fluid ticks (fail-open). Level 3 bytecode bridge.
 *
 * Spark 12-30 03:26:04 (12A ACTIVE): tickServer 58,468 ms / 775 ticks = 75.4 ms/tick (12.9 TPS);
 * ServerLevel#tickFluid 19,700 ms (25.4 ms/tick) -> FlowingFluid#tick 18,836 ms (24.3 ms/tick).
 * Flowing Fluids' auto-performance is already at its slowest level ("auto_perf_default_slow_9:
 * cannot set the tick rate any slower") and is a tick-rate delay, not a count cap: every
 * scheduled fluid tick collected for the current server tick runs back-to-back inside
 * LevelTicks#runCollectedTicks -> ServerLevel#tickFluid(BlockPos, Fluid), so one cascade
 * (187,335 water blocks within 96 blocks of 1259, -396) monopolises the tick.
 *
 * Mechanism: measure wall time spent in ServerLevel#tickFluid per (ServerLevel, game tick). Once
 * the measured total reaches FBC_FLUID_BUDGET_NANOS (5 ms), any further scheduled fluid tick of
 * that tick is deferred: re-scheduled at the same position and fluid via
 * LevelAccessor.scheduleTick(pos, fluid, fluid.getTickDelay(level)) and cancelled at HEAD.
 * The tick is delayed, never dropped: water leveling, displacement, flow distance
 * (waterFlowDistance stays 4), lava behaviour and config/flowing_fluids.json are untouched.
 * The budget resets when ServerLevel.getGameTime() advances; each ServerLevel has its own
 * counters (vanilla added @Unique fields), so dimensions do not borrow each other's budget.
 *
 * v1.6.3: budget lowered 10 ms -> 5 ms; v1.8.0: 5 ms -> 4 ms (post-v1.7.0 profile 06:04:00:
 * tickFluid 6.56 ms/tick, budget 5 ms + overhead; tickServer 61.6 ms/tick). Old note: tickServer 60.4 ms/tick,
 * tickFluid 11.26 = 10.56 real work + 0.70 overhead; 5 ms budget projects tickFluid 6.26).
 *
 * Fail-open: any Throwable in the accounting leaves the original tickFluid to run unchanged.
 */
@Mixin(value = ServerLevel.class, remap = false)
public abstract class FluidTickGovernorMixin {
    /** Measured ServerLevel#tickFluid time allowed per ServerLevel per game tick: 4 ms. */
    @Unique
    private static final long FBC_FLUID_BUDGET_NANOS = 4_000_000L;

    /** gameTime of the tick the counters below describe; Long.MIN_VALUE = none yet. */
    @Unique
    private long fbc$fluidTickWindow = Long.MIN_VALUE;

    /** nanoTime spent in allowed tickFluid calls during fbc$fluidTickWindow. */
    @Unique
    private long fbc$fluidUsedNanos;

    /** nanoTime at HEAD of the tickFluid call currently on the stack; 0 = not inside one. */
    @Unique
    private long fbc$fluidStartNanos;

    @Inject(
            method = "tickFluid(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/material/Fluid;)V",
            at = @At("HEAD"),
            cancellable = true,
            remap = false)
    private void fbc$fluidBudgetHead(BlockPos pos, Fluid fluid, CallbackInfo ci) {
        try {
            ServerLevel self = (ServerLevel) (Object) this;
            this.fbc$fluidStartNanos = 0L;
            long gameTime = self.getGameTime();
            if (this.fbc$fluidTickWindow != gameTime) {
                this.fbc$fluidTickWindow = gameTime;
                this.fbc$fluidUsedNanos = 0L;
            }
            if (this.fbc$fluidUsedNanos >= FBC_FLUID_BUDGET_NANOS) {
                // Only a fluid that would actually be ticked is deferred; a stale queued tick
                // (fluid already changed at pos) falls through to the original cheap check.
                if (self.getFluidState(pos).is(fluid)) {
                    int delay = Math.max(1, fluid.getTickDelay(self));
                    self.scheduleTick(pos, fluid, delay);
                    ci.cancel();
                }
                return;
            }
            this.fbc$fluidStartNanos = System.nanoTime();
        } catch (Throwable ignored) {
            this.fbc$fluidStartNanos = 0L; // fail-open: run the original
        }
    }

    @Inject(
            method = "tickFluid(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/material/Fluid;)V",
            at = @At("RETURN"),
            remap = false)
    private void fbc$fluidBudgetReturn(BlockPos pos, Fluid fluid, CallbackInfo ci) {
        try {
            long start = this.fbc$fluidStartNanos;
            if (start == 0L) {
                return;
            }
            this.fbc$fluidStartNanos = 0L;
            long elapsed = System.nanoTime() - start;
            if (elapsed > 0L) {
                this.fbc$fluidUsedNanos += elapsed;
            }
        } catch (Throwable ignored) {
            // fail-open: accounting only
        }
    }
}
