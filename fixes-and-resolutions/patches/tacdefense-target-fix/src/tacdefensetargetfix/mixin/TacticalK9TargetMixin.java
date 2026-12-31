package tacdefensetargetfix.mixin;

import net.minecraft.world.entity.monster.Enemy;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;

/**
 * Military Base Defenses & Tactical K9 Units 1.0.0 (tacdefense): TacticalK9Entity#registerGoals
 * adds `new NearestAttackableTargetGoal(this, Monster.class, true, predicate)`. Replace the
 * target class argument with Enemy so K9s also engage hostile mobs that implement Enemy
 * without extending Monster (e.g. Spore). The goal's own predicate is unchanged.
 */
@Mixin(targets = "com.benbo3311.tacdefense.entity.TacticalK9Entity", remap = false)
public abstract class TacticalK9TargetMixin {
    @ModifyArg(
            method = "registerGoals()V",
            at = @At(
                    value = "INVOKE",
                    target = "Lnet/minecraft/world/entity/ai/goal/target/NearestAttackableTargetGoal;<init>(Lnet/minecraft/world/entity/Mob;Ljava/lang/Class;ZLjava/util/function/Predicate;)V"),
            index = 1,
            remap = false)
    private Class<?> tdf$enemyTargetClass(Class<?> original) {
        return Enemy.class;
    }
}
