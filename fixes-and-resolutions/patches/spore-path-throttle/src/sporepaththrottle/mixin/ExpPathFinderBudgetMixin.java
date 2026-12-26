package sporepaththrottle.mixin;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyVariable;

/**
 * Clamp the node-visit budget handed to Spore's ExpPathFinder.
 *
 * PathNavigation constructs its PathFinder with floor(followRange * 16) as maxVisitedNodes
 * (verified with javap on client-1.21.1-20240808.144430-srg.jar: PathNavigation.&lt;init&gt;
 * calls createPathFinder(floor(FOLLOW_RANGE * 16.0)) and PathFinder.&lt;init&gt;(NodeEvaluator, int)).
 * Spore's ExpPathFinder (constructor descriptor (NodeEvaluator, int), verified with javap on
 * spore_1.21.1_2.2.0j_neo.jar) passes that budget straight to PathFinder. Spore entities carry
 * follow ranges from 8 to 128 (e.g. Infected 32 -> 512, Usurper 64 -> 1024, Proto 128 -> 2048),
 * so the A* search gets a larger budget than any vanilla follow-range-32 mob.
 *
 * This mixin caps the constructor argument at 512 (the vanilla follow-range-32 budget).
 * Aggro ranges, attack goals, spawn/despawn caps and the PathFinder itself are untouched.
 *
 * The handler is static because Mixin requires every injector that targets a constructor
 * before the super() delegate call (here @At("HEAD") of <init>) to be static — without
 * static it throws InvalidInjectionException at class load and crashes the entity tick
 * (observed 2026-12-26 16:16:59 and 16:49:17 on spore_1.21.1_2.2.0j_neo.jar, Busser
 * evolution loading ExpPathFinder for the first time).
 */
@Mixin(targets = "com.Harbinger.Spore.Sentities.AI.NeuralProcessing.Experimental.ExpPathFinder")
public abstract class ExpPathFinderBudgetMixin {
    private static final Logger LOGGER = LoggerFactory.getLogger("spore-path-throttle");

    /** Maximum visited-node budget passed to ExpPathFinder (vanilla follow-range-32 budget = 32 * 16). */
    private static final int SPT_MAX_VISITED_NODES = 512;

    private static boolean spt$clampLogged;

    @ModifyVariable(method = "<init>", at = @At("HEAD"), argsOnly = true, ordinal = 0)
    private static int spt$clampVisitedNodes(int maxVisitedNodes) {
        if (maxVisitedNodes > SPT_MAX_VISITED_NODES) {
            if (!spt$clampLogged) {
                spt$clampLogged = true;
                LOGGER.info(
                        "spore-path-throttle: clamping ExpPathFinder maxVisitedNodes {} -> {}",
                        maxVisitedNodes,
                        SPT_MAX_VISITED_NODES);
            }
            return SPT_MAX_VISITED_NODES;
        }
        return maxVisitedNodes;
    }
}
