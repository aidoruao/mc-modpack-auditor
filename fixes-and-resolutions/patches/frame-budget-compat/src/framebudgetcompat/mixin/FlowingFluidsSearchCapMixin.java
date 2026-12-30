package framebudgetcompat.mixin;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.level.block.state.BlockState;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Flowing Fluids (2.0.3) ConnectedPlaceSearch fail-open visited-node cap.
 *
 * Spark 12-30 02:43:45 (12A): the server thread spent 24,160 ms of 60,000 in tickFluid;
 * FlowingFluids' tick mixin -> ConnectedPlaceSearch.addSurroundingPositions was 4,856 ms
 * incl (1,516 self). The search is depth-bounded by FFFluidUtils (waterFlowDistance,
 * clamped 1..8; currently 4), so with depth 4 toCheck holds at most ~5 entries and the cap
 * below is a safety ceiling, not a hot-path limit: it only fires if a config/mod raises the
 * depth or branching past the normal envelope. Normal 4-block flow is untouched.
 *
 * Injection: HEAD of tryAdd, return false once seen.size() >= FBC_MAX_VISITED. tryAdd's
 * false result stops addSurroundingPositions (cardinal loop returns on false) and the
 * caller's loop ends because toCheck stops growing; the caller then uses the best
 * destination found so far from its own scan of toCheck. Fail-open: any Throwable leaves
 * the original method to run.
 */
@Mixin(targets = "traben.flowing_fluids.FFFluidUtils$ConnectedPlaceSearch", remap = false)
public abstract class FlowingFluidsSearchCapMixin {
    private static final int FBC_MAX_VISITED = 64;

    @Shadow @Final
    it.unimi.dsi.fastutil.longs.LongSet seen;

    @Inject(
        method = "tryAdd(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/state/BlockState;Lnet/minecraft/core/Direction;)Z",
        at = @At("HEAD"),
        cancellable = true,
        remap = false
    )
    private void fbc$capVisited(BlockPos from, BlockState fromState, Direction dir, CallbackInfoReturnable<Boolean> cir) {
        try {
            if (this.seen != null && this.seen.size() >= FBC_MAX_VISITED) {
                cir.setReturnValue(false);
            }
        } catch (Throwable ignored) {
            // fail-open: run the original tryAdd
        }
    }
}
