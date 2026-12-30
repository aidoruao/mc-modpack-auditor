package framebudgetcompat.mixin;

import framebudgetcompat.section.FbcPathMeta;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.CollisionGetter;
import net.minecraft.world.level.pathfinder.PathType;
import net.minecraft.world.level.pathfinder.PathfindingContext;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * v2.0.0 pathfinding fast path on PathfindingContext#getPathTypeFromState(int,int,int).
 *
 * Spark profile 2026-12-30 14:38:08 (12A_BENCH, v1.9.0): PathFinder#findPath 5.23 ms/tick
 * (top-level), of which PathfindingContext#getBlockState 1.25 self, Fabric
 * LandPathNodeTypesRegistry handler 1.25 inclusive, NodeEvaluator#isBurningBlock 1.25 inclusive,
 * WalkNodeEvaluator#getPathTypeFromState 0.24 self, plus tag-set probes 0.71 self.
 *
 * For a non-FALLBACK cell in a PathNavigationRegion with section metadata, PathClassifier has
 * already stored the exact PathType ordinal (bits 8-12), so the block-state lookup, tag probes,
 * burning checks and the Fabric RETURN handler are skipped. FALLBACK cells, missing sections,
 * non-PathNavigationRegion levels (e.g. ServerLevel contexts) and an active Fabric registry
 * entry fall through to the original method unchanged. mutablePos is still updated so NeoForge
 * callers (checkNeighbourBlocks -> currentEvalPos) see the contract of the original method.
 */
@Mixin(value = PathfindingContext.class, remap = false)
public abstract class PathfindingContextMetaMixin {
    @Shadow
    private CollisionGetter level;

    @Shadow
    private BlockPos.MutableBlockPos mutablePos;

    @Inject(
            method = "getPathTypeFromState(III)Lnet/minecraft/world/level/pathfinder/PathType;",
            at = @At("HEAD"),
            cancellable = true,
            remap = false)
    private void fbc$fastPathTypeFromState(int x, int y, int z, CallbackInfoReturnable<PathType> cir) {
        try {
            PathType type = FbcPathMeta.pathTypeAt(this.level, x, y, z);
            if (type != null) {
                this.mutablePos.set(x, y, z);
                cir.setReturnValue(type);
            }
        } catch (Throwable ignored) {
            // fail-open: run the original method
        }
    }
}
