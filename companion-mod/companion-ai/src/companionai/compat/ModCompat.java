package companionai.compat;

/**
 * The single place where third-party mod ids / namespaces used by companion-ai live.
 *
 * <p>Core behaviour classes ({@code companionai.entity.*}, {@code companionai.planner.*})
 * must not hardcode third-party mod ids (enforced by scripts/prelaunch_gate.py); they ask
 * this class instead. Every list here is optional: when the mod is absent the check simply
 * returns false and callers fall back to vanilla behaviour. Anything that cannot be decided
 * is reported as {@code UNKNOWN(reason)} rather than assumed.
 */
public final class ModCompat {
    private ModCompat() {
    }

    /** Namespaces whose entities are treated as hostile even without Monster/Enemy. */
    public static final String[] HOSTILE_NAMESPACES = {"spore", "born_in_chaos", "the_obsessed"};
    /** Prefix used to spot Spore-family entities for target ordering. */
    public static final String SPORE_NAMESPACE = "spore";
    /** Ally namespace (lategame golems). */
    public static final String ALLY_NAMESPACE = "lategamegolems";
    /** Mod ids reported in the SpatialSnapshot "mods" block. */
    public static final String[] SNAPSHOT_MODS = {
        "spore", "born_in_chaos_v1", "the_obsessed", "lategamegolems",
        "blockcollapse", "cataclysm", "majruszsdifficulty"
    };
    /** LSO water items recognised as drinkable by the needs goal. */
    public static final String WATER_BOTTLE_ID = "legendarysurvivaloverhaul:purified_water_bottle";
    public static final String WATER_BAG_ID = "legendarysurvivaloverhaul:water_plant_bag";

    public static boolean isHostileNamespace(String namespace) {
        if (namespace == null || namespace.isEmpty()) {
            return false;
        }
        for (String ns : HOSTILE_NAMESPACES) {
            if (namespace.equals(ns) || namespace.startsWith(ns + "_")) {
                return true;
            }
        }
        return false;
    }

    public static boolean isSporeNamespace(String namespace) {
        return SPORE_NAMESPACE.equals(namespace);
    }

    public static boolean isAllyNamespace(String namespace) {
        return ALLY_NAMESPACE.equals(namespace);
    }

    public static boolean isWaterItemId(String id) {
        return WATER_BOTTLE_ID.equals(id) || WATER_BAG_ID.equals(id);
    }

    /** Marker for a capability that could not be probed; never thrown, always logged. */
    public static String unknown(String reason) {
        return "UNKNOWN(" + reason + ")";
    }
}
