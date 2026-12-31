package hexlandsfabricseed.mixin;

import net.minecraft.world.level.biome.Climate;
import net.minecraft.world.level.levelgen.NoiseRouter;
import net.minecraft.world.level.levelgen.RandomState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * HexLands 6.0.0 (NeoForge) + Forgified Fabric API biome-api-v1: HexRandomState builds a new
 * Climate.Sampler and calls XPlatform.copyFabricCachedClimateSamplerSeed(...), which is a no-op
 * on the Forge platform; Fabric's NoiseChunk mixin then calls fabric_getSeed() on the new
 * sampler -> NullPointerException (this.seed is null) during chunk generation at world load.
 *
 * Fix: on HexRandomState <init> RETURN, copy the Fabric seed (fabric_getSeed / fabric_setSeed)
 * from the original RandomState.sampler() to the hex sampler via reflection. Fully fail-open:
 * absent methods (non-Fabric loader) or any error -> nothing happens.
 */
@Mixin(targets = "com.alcatrazescapee.hexlands.world.HexRandomState", remap = false)
public abstract class HexRandomStateSeedMixin {
    @Inject(method = "<init>", at = @At("RETURN"), remap = false)
    private void hfs$copyFabricSeed(RandomState state, NoiseRouter hexRouter, Climate.Sampler hexSampler, CallbackInfo ci) {
        try {
            if (state == null || hexSampler == null) {
                return;
            }
            Climate.Sampler original = state.sampler();
            if (original == null || original == hexSampler) {
                return;
            }
            java.lang.reflect.Method getter = original.getClass().getMethod("fabric_getSeed");
            long seed = ((Long) getter.invoke(original)).longValue();
            java.lang.reflect.Method setter = hexSampler.getClass().getMethod("fabric_setSeed", long.class);
            setter.invoke(hexSampler, seed);
        } catch (Throwable ignored) {
            // fail-open: no Fabric biome api or seed unavailable -> leave as is
        }
    }
}
