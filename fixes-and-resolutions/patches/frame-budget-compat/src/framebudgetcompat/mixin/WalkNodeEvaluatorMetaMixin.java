package framebudgetcompat.mixin;

import framebudgetcompat.section.FbcPathMeta;
import net.minecraft.world.level.pathfinder.PathType;
import net.minecraft.world.level.pathfinder.PathfindingContext;
import net.minecraft.world.level.pathfinder.WalkNodeEvaluator;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * v2.0.0 pathfinding fast path on WalkNodeEvaluator#checkNeighbourBlocks(PathfindingContext,
 * int,int,int,PathType).
 *
 * NeoForge's patched checkNeighbourBlocks (verified with javap on neoforge-21.1.268-client.jar)
 * fetches level.getBlockState(currentEvalPos()) for each of the 24 neighbour cells and calls the
 * block/fluid getAdjacentBlockPathType hooks, then applies the vanilla DANGER_* mapping. That
 * fetch is 1.25 ms/tick of the 5.23 ms/tick PathFinder#findPath cost (profile 14:38:08).
 *
 * FbcPathMeta.checkNeighbourBlocks answers the same 24-cell scan from the section metadata and
 * returns null (original method runs) whenever any neighbour is FALLBACK/unknown or the level is
 * not a metadata-covered PathNavigationRegion. Mod blocks/fluids that override the NeoForge path
 * hooks are FALLBACK-marked by PathClassifier, so the default adjacency results handled here are
 * exactly the vanilla DANGER_* mapping (sweet berry bush -> DAMAGE_OTHER -> DANGER_OTHER,
 * burning blocks -> DAMAGE_FIRE/LAVA -> DANGER_FIRE).
 */
@Mixin(value = WalkNodeEvaluator.class, remap = false)
public abstract class WalkNodeEvaluatorMetaMixin {
    @Inject(
            method = "checkNeighbourBlocks(Lnet/minecraft/world/level/pathfinder/PathfindingContext;IIILnet/minecraft/world/level/pathfinder/PathType;)Lnet/minecraft/world/level/pathfinder/PathType;",
            at = @At("HEAD"),
            cancellable = true,
            remap = false)
    private static void fbc$fastCheckNeighbourBlocks(PathfindingContext context, int x, int y, int z, PathType pathType, CallbackInfoReturnable<PathType> cir) {
        try {
            PathType result = FbcPathMeta.checkNeighbourBlocks(context, x, y, z, pathType);
            if (result != null) {
                cir.setReturnValue(result);
            }
        } catch (Throwable ignored) {
            // fail-open: run the original method
        }
    }
}
