package tacdefensetargetfix.mixin;

import com.benbo3311.tacdefense.entity.BaseStructureEntity;
import com.benbo3311.tacdefense.entity.DefenseTurretEntity;
import com.benbo3311.tacdefense.entity.TacticalK9Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.monster.Enemy;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Military Base Defenses & Tactical K9 Units 1.0.0 (tacdefense): the turret target predicate
 * (lambda$findBestTarget$0) checks `instanceof Monster`, so hostile mobs that implement
 * net.minecraft.world.entity.monster.Enemy without extending Monster (Spore's Infected /
 * Organoid / EvolvedInfected and all other Enemy-implementing mods) are ignored.
 * Widen the check to Enemy (Monster implements Enemy), keeping the same exclusion list and
 * line-of-sight check. Fail-open: any Throwable leaves the original predicate result.
 */
@Mixin(targets = "com.benbo3311.tacdefense.entity.DefenseTurretEntity", remap = false)
public abstract class DefenseTurretTargetMixin {
    @Inject(
            method = "lambda$findBestTarget$0(Lnet/minecraft/world/entity/LivingEntity;)Z",
            at = @At("HEAD"),
            cancellable = true,
            remap = false)
    private boolean tdf$isHostileTarget(LivingEntity target, CallbackInfoReturnable<Boolean> cir) {
        try {
            boolean ok = target != null
                    && target.isAlive()
                    && target instanceof Enemy
                    && !(target instanceof DefenseTurretEntity)
                    && !(target instanceof TacticalK9Entity)
                    && !(target instanceof BaseStructureEntity)
                    && ((LivingEntity) (Object) this).hasLineOfSight(target);
            cir.setReturnValue(ok);
        } catch (Throwable ignored) {
            // fail-open: original Monster-only predicate
        }
        return false;
    }
}
