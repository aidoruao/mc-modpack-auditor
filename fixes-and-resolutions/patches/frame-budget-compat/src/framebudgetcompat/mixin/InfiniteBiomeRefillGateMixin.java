package framebudgetcompat.mixin;

import net.minecraft.core.Holder;
import net.minecraft.tags.BiomeTags;
import net.minecraft.world.level.biome.Biome;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Flowing Fluids (2.0.3) infinite-biome refill gate: oceans only, at sea level only (fail-open).
 * Level 3 bytecode bridge. v1.6.4.
 *
 * Bytecode (javap on flowing_fluids-2.0.3-1.21-neoforge.jar):
 *  - FFFluidUtils.matchInfiniteBiomes(Holder)Z returns true for biomes in
 *    FlowingFluids.infiniteBiomeTags = {#minecraft:is_ocean, #minecraft:is_river,
 *    #minecraft:is_beach} or the hard-coded set {minecraft:swamp, minecraft:mangrove_swamp}.
 *  - FFFluidUtils.isWithinInfiniteBiomeHeights(seaLevel, y)Z returns (seaLevel == y ||
 *    seaLevel - 1 == y) when FFConfig.fastBiomeRefillAtSeaLevelOnly, else (y <= seaLevel && y > 0).
 *  - MixinWaterFluid.randomTick computes both, then ff$tryBiomeFillOrDrain(...): sea-level branch
 *    sets amount-2 (drain), non-sea-level branch sets amount+2 (refill); BOTH branches require
 *    isInfBiome (slot 6) and hasSkyLight (slot 8). ff$tryRainFill skips rain refill when
 *    isInfBiome && isWithin. MixinFlowingFluid.ff$tickMixin uses the same pair for the
 *    non-consume branch (infiniteWaterBiomeNonConsumeChance).
 *
 * Changes here (no config file edit; config/flowing_fluids.json is untouched):
 *  1. matchInfiniteBiomes: when the original returns true, return true only if the biome is in
 *     #minecraft:is_ocean (9 vanilla oceans + terralith:deep_warm_ocean in this pack). Rivers,
 *     beaches, swamps and mangrove swamps therefore lose the infinite-biome refill; plains and
 *     inland biomes already returned false.
 *  2. isWithinInfiniteBiomeHeights: return (seaLevel == y || seaLevel - 1 == y) - the
 *     fastBiomeRefillAtSeaLevelOnly semantics - regardless of the config flag, so an ocean
 *     refill/drain can only happen at the sea-level block and one block below it.
 *
 * Side effect (same pair feeds ff$tryRainFill): rivers, beaches, swamps and ocean water below
 * seaLevel-1 are no longer classified as "infinite biome within heights", so the rain-refill
 * skip no longer applies there; rain refill (rainRefillChance, raining, canSeeSky, not desert)
 * follows the normal-biome path as it already does for plains.
 *
 * Nothing else changes: waterFlowDistance (4), playerBlockDistanceForFlowing (0),
 * autoPerformanceMode, lava, mob spawning and the flood-fill flow are untouched.
 * Fail-open: any Throwable leaves the original return value.
 */
@Mixin(targets = "traben.flowing_fluids.FFFluidUtils", remap = false)
public abstract class InfiniteBiomeRefillGateMixin {
    @Inject(
        method = "matchInfiniteBiomes(Lnet/minecraft/core/Holder;)Z",
        at = @At("RETURN"),
        cancellable = true,
        remap = false
    )
    private static void fbc$oceanOnlyInfiniteBiomes(Holder<Biome> biome, CallbackInfoReturnable<Boolean> cir) {
        try {
            if (cir.getReturnValueZ() && biome != null && !biome.is(BiomeTags.IS_OCEAN)) {
                cir.setReturnValue(false);
            }
        } catch (Throwable ignored) {
            // fail-open: keep the original result
        }
    }

    @Inject(
        method = "isWithinInfiniteBiomeHeights(II)Z",
        at = @At("RETURN"),
        cancellable = true,
        remap = false
    )
    private static void fbc$seaLevelOnlyInfiniteHeights(int seaLevel, int y, CallbackInfoReturnable<Boolean> cir) {
        try {
            boolean seaLevelOnly = (y == seaLevel) || (y == seaLevel - 1);
            if (cir.getReturnValueZ() != seaLevelOnly) {
                cir.setReturnValue(seaLevelOnly);
            }
        } catch (Throwable ignored) {
            // fail-open: keep the original result
        }
    }
}
