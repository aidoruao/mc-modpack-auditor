package companionai.entity;

import companionai.compat.ModCompat;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.monster.Monster;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;

/** Hostile classification shared by the companion goals and the spatial snapshot. */
public final class ThreatClassifier {
    private ThreatClassifier() {
    }

    /**
     * Hostile if its namespace is listed in {@link ModCompat#HOSTILE_NAMESPACES} or it is a
     * vanilla Monster / Enemy. Players and other companions are never hostile.
     */
    public static boolean isHostile(LivingEntity candidate) {
        if (candidate instanceof Player || candidate instanceof CompanionEntity) {
            return false;
        }
        if (!candidate.isAlive()) {
            return false;
        }
        if (ModCompat.isHostileNamespace(namespace(candidate))) {
            return true;
        }
        return candidate instanceof Monster || candidate instanceof Enemy;
    }

    public static boolean isSpore(LivingEntity candidate) {
        return ModCompat.isSporeNamespace(namespace(candidate));
    }

    public static boolean isGolemAlly(LivingEntity candidate) {
        return ModCompat.isAllyNamespace(namespace(candidate));
    }

    public static String namespace(LivingEntity entity) {
        ResourceLocation key = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType());
        return key == null ? "" : key.getNamespace();
    }

    public static String typeId(LivingEntity entity) {
        ResourceLocation key = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType());
        return key == null ? "unknown" : key.toString();
    }

    /** Hostiles inside {@code radius} of the companion, nearest first (stable by entity id). */
    public static List<LivingEntity> nearbyHostiles(Level level, CompanionEntity companion, double radius) {
        List<LivingEntity> found = new ArrayList<>(level.getEntitiesOfClass(
                LivingEntity.class,
                companion.getBoundingBox().inflate(radius),
                candidate -> isHostile(candidate) && candidate.distanceToSqr(companion) <= radius * radius));
        found.sort(Comparator.<LivingEntity>comparingDouble(e -> companion.distanceToSqr(e)).thenComparingInt(LivingEntity::getId));
        return found;
    }
}
