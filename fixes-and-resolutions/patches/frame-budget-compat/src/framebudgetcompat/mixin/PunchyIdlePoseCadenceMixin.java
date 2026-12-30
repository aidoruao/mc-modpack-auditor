package framebudgetcompat.mixin;

import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * v2.1.0: Punchy IdlePoseStateMachine tick every 2nd client tick (fail-open).
 *
 * Spark profile 2026-12-30 16:14:11 (12A_BENCH, v2.0.1): fireClientTickPost 5.37 ms/tick,
 * PunchyClient tick 1.491, of which IdlePoseStateMachine#tick 0.349 (resolveIdleForArmBase
 * 0.343 -> CustomAnimationResolver#resolveNamedOrTypeFallback 0.336 and
 * PunchyTuningConfig#getMixPreferredOptionForType 0.325 -> payloadFromGroup 0.280). The idle
 * arm pose is a slow ambient state; selecting it at 10 Hz instead of 20 Hz is not visible
 * (the pose itself is blended by the renderer every frame). Descriptor verified with
 * javap -s on punchy-3.2c-neoforge-1.21.1.jar: public void tick(Minecraft)V.
 */
@Mixin(targets = "punchy.client.state.IdlePoseStateMachine", remap = false)
public abstract class PunchyIdlePoseCadenceMixin {
    @Unique
    private long fbc$idlePoseCalls;

    @Inject(method = "tick(Lnet/minecraft/client/Minecraft;)V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$cadence(Minecraft minecraft, CallbackInfo ci) {
        try {
            if ((this.fbc$idlePoseCalls++ & 1L) != 0L) {
                ci.cancel();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
    }
}
