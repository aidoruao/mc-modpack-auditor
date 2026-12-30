package framebudgetcompat.mixin;

import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.ExperienceOrb;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * ExperienceOrb tick cadence, 1 tick in 4 (fail-open, Level 3 bytecode bridge).
 *
 * Spark 12-30 03:48:34: ExperienceOrb#tick 928 ms = 0.95 ms/tick (39 orbs). Same mechanism as
 * ItemTickCadenceMixin: an orb whose tickCount is not 1 mod 4 skips its whole tick (gravity,
 * move, follow-player, Entity#tick); every 4th tick the vanilla tick runs unchanged.
 *
 * tickCount is incremented once per game tick by ServerLevel/ClientLevel#tickNonPassenger before
 * Entity#tick(), so it already counts game ticks here and is not touched by this mixin. Ticking on
 * tickCount % 4 == 1 keeps the vanilla gate `tickCount % 20 == 1` for scanForEntities (merge and
 * follow-player scan) aligned: every tickCount == 1 mod 20 is also 1 mod 4, so the scan still
 * runs every 20 game ticks.
 *
 * age is advanced for the 3 skipped ticks (age += 3; vanilla then adds 1) so the 6,000-tick orb
 * lifetime is unchanged. Pickup is unchanged: ExperienceOrb#playerTouch is called from the
 * player's own tick, not from the orb tick.
 * Fail-open: any Throwable leaves the vanilla tick to run.
 */
@Mixin(value = ExperienceOrb.class, remap = false)
public abstract class XpOrbTickCadenceMixin {
    private static final int FBC_XP_CADENCE = 4;

    @Shadow
    private int age;

    // tickCount is declared on net.minecraft.world.entity.Entity (public field), not on
    // ExperienceOrb: a @Shadow here fails at apply time with "No refMap loaded". Read it
    // through a plain superclass field access instead.

    @Inject(method = "tick()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$xpCadenceHead(CallbackInfo ci) {
        try {
            int tickCount = ((Entity) (Object) this).tickCount;
            if ((tickCount & (FBC_XP_CADENCE - 1)) != 1) {
                ci.cancel();
                return;
            }
            this.age += FBC_XP_CADENCE - 1;
        } catch (Throwable ignored) {
            // fail-open: run the original tick
        }
    }
}
