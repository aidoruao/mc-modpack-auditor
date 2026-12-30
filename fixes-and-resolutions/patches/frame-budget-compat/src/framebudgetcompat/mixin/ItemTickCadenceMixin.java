package framebudgetcompat.mixin;

import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.item.ItemEntity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * ItemEntity tick cadence, 1 tick in 4 (fail-open, Level 3 bytecode bridge).
 *
 * Spark 12-30 03:48:34 (12A ACTIVE): ItemEntity#tick 3,808 ms = 3.92 ms/tick with 230-266 loose
 * items near the player; ItemEntity is the largest entity class by count. An ItemEntity whose
 * tickCount is not 0 mod 4 skips its whole tick (motion, block collision sweep, water
 * state/fluid pushing, merge check); on every 4th tick the vanilla tick runs unchanged.
 *
 * tickCount is incremented once per game tick by ServerLevel#tickNonPassenger (and
 * ClientLevel#tickNonPassenger) BEFORE Entity#tick(), so it already counts game ticks here; it is
 * not touched by this mixin. Ticking on tickCount % 4 == 0 keeps the vanilla merge gate
 * `tickCount % (isInWater ? 2 : 40) == 0` aligned: every tickCount multiple of 40 is also a
 * multiple of 4, so mergeWithNeighbours still runs every 40 game ticks. (In water the gate is
 * every 2 ticks in vanilla and now runs every 4 game ticks.)
 *
 * age and pickupDelay are advanced for the 3 skipped ticks before the ticked frame runs:
 *   - age += 3 (vanilla then adds 1) -> the 6,000-tick despawn is unchanged (the field is left
 *     alone when it is the -32768 infinite-lifetime sentinel);
 *   - pickupDelay = max(0, pickupDelay - 3) (vanilla then subtracts 1 while > 0) -> the pickup
 *     delay is unchanged. ItemEntity#playerTouch (driven by the player's own tick) still requires
 *     pickupDelay == 0, so pickups stay instantaneous when the player touches the item.
 *
 * Nothing is dropped or removed; an item is ticked every 4th game tick and moves in 4-tick steps.
 * Fail-open: any Throwable in the handler leaves the vanilla tick to run.
 */
@Mixin(value = ItemEntity.class, remap = false)
public abstract class ItemTickCadenceMixin {
    private static final int FBC_ITEM_CADENCE = 4;

    @Shadow
    private int age;

    @Shadow
    private int pickupDelay;

    // tickCount is declared on net.minecraft.world.entity.Entity (public field), not on
    // ItemEntity: a @Shadow here fails at apply time with "No refMap loaded" (crash
    // 2026-12-30 04:50:15). Read it through a plain superclass field access instead.

    @Inject(method = "tick()V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$itemCadenceHead(CallbackInfo ci) {
        try {
            int tickCount = ((Entity) (Object) this).tickCount;
            if ((tickCount & (FBC_ITEM_CADENCE - 1)) != 0) {
                ci.cancel();
                return;
            }
            if (this.age != -32768) {
                this.age += FBC_ITEM_CADENCE - 1;
            }
            if (this.pickupDelay > 0 && this.pickupDelay != 32767) {
                this.pickupDelay = Math.max(0, this.pickupDelay - (FBC_ITEM_CADENCE - 1));
            }
        } catch (Throwable ignored) {
            // fail-open: run the original tick
        }
    }
}
