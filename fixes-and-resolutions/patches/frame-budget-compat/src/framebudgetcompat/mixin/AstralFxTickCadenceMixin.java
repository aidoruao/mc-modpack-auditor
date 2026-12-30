package framebudgetcompat.mixin;

import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * AstralRealms ElementSpellRenderer#clientTick on every 2nd client tick (fail-open, Level 3
 * bridge). v1.7.0.
 *
 * Spark 12-30 05:00:44: AstralRealms 1.28 ms/frame -> ElementSpellRenderer#clientTick 1.15.
 * The method copies ACTIVE, ticks each active FX, then loops the static MODULES list calling
 * FxModule#endTick for every registered module (118 anonymous FxModule classes in this pack:
 * IceTitanFx, FireflyLanternFx, CinderFx, ...; each 8-64 ms/60 s). The MODULES loop has no
 * empty/skip guard. Cadence: cancel every 2nd call of clientTick (spell FX animate at 10 Hz).
 * Fail-open.
 */
@Mixin(targets = "com.astralrealms.client.fx.ElementSpellRenderer", remap = false)
public abstract class AstralFxTickCadenceMixin {
    @Unique
    private static long fbc$astralCalls;

    @Inject(method = "clientTick(Lnet/minecraft/client/Minecraft;)V", at = @At("HEAD"), cancellable = true, remap = false)
    private static void fbc$cadence(Minecraft mc, CallbackInfo ci) {
        try {
            if ((fbc$astralCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
