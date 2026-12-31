package hexlandsfabricseed.mixin;

import com.alcatrazescapee.hexlands.util.HexSettings;
import com.alcatrazescapee.hexlands.world.HexRandomState;
import net.minecraft.world.level.biome.Climate;
import net.minecraft.world.level.levelgen.NoiseGeneratorSettings;
import net.minecraft.world.level.levelgen.RandomState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * HexLands 6.0.0 (NeoForge) + Forgified Fabric API biome-api-v1: HexRandomState.modify builds a
 * new Climate.Sampler, calls XPlatform.copyFabricCachedClimateSamplerSeed(original, hex) (no-op on
 * ForgePlatform) and then RandomStateAccessor.setSampler(state, hex) -- so state.sampler() becomes
 * the new sampler with Fabric's cached seed field still null. NoiseChunk.<init> (Fabric mixin)
 * reads randomState.sampler().fabric_getSeed() -> NPE "this.seed is null" during chunk generation.
 *
 * Fix: capture the Fabric seed from RandomState.sampler() at HEAD of HexRandomState.modify (the
 * original, seeded sampler), then on RETURN set it on the produced HexRandomState.hexSampler via
 * fabric_setSeed(long). Reflection + fail-open: missing Fabric methods or any error -> no-op.
 */
@Mixin(targets = "com.alcatrazescapee.hexlands.world.HexRandomState", remap = false)
public abstract class HexRandomStateSeedMixin {
    @Unique
    private static volatile long hfs$seed;
    @Unique
    private static volatile boolean hfs$haveSeed;

    @Inject(method = "modify(Lnet/minecraft/world/level/levelgen/RandomState;Lnet/minecraft/world/level/levelgen/NoiseGeneratorSettings;Lcom/alcatrazescapee/hexlands/util/HexSettings;)Lcom/alcatrazescapee/hexlands/world/HexRandomState;", at = @At("HEAD"), remap = false)
    private static void hfs$captureSeed(RandomState state, NoiseGeneratorSettings settings, HexSettings hexSettings, CallbackInfoReturnable<HexRandomState> cir) {
        try {
            hfs$haveSeed = false;
            if (state == null) {
                return;
            }
            Climate.Sampler original = state.sampler();
            if (original == null) {
                return;
            }
            java.lang.reflect.Method getter = original.getClass().getMethod("fabric_getSeed");
            hfs$seed = ((Long) getter.invoke(original)).longValue();
            hfs$haveSeed = true;
        } catch (Throwable ignored) {
            // fail-open: no Fabric biome api or seed unavailable
        }
    }

    @Inject(method = "modify(Lnet/minecraft/world/level/levelgen/RandomState;Lnet/minecraft/world/level/levelgen/NoiseGeneratorSettings;Lcom/alcatrazescapee/hexlands/util/HexSettings;)Lcom/alcatrazescapee/hexlands/world/HexRandomState;", at = @At("RETURN"), remap = false)
    private static void hfs$applySeed(RandomState state, NoiseGeneratorSettings settings, HexSettings hexSettings, CallbackInfoReturnable<HexRandomState> cir) {
        try {
            if (!hfs$haveSeed) {
                return;
            }
            HexRandomState result = cir.getReturnValue();
            if (result == null) {
                return;
            }
            Climate.Sampler hex = result.hexSampler();
            if (hex == null) {
                return;
            }
            java.lang.reflect.Method setter = hex.getClass().getMethod("fabric_setSeed", long.class);
            setter.invoke(hex, hfs$seed);
        } catch (Throwable ignored) {
            // fail-open
        } finally {
            hfs$haveSeed = false;
        }
    }
}
