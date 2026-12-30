package companionai.compat;

import java.lang.reflect.Method;
import net.minecraft.core.BlockPos;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.neoforged.fml.ModList;

/**
 * Fail-open optional bridge to Legendary Survival Overhaul (LSO) 1.21.1-3.0.0-alpha.
 *
 * <p>Every call is reflection-only so companion-ai has no hard dependency on LSO and never
 * crashes when LSO is absent. Signatures were verified with javap against
 * {@code legendarysurvivaloverhaul-1.21.1-3.0.0-alpha.jar}:
 * <ul>
 *   <li>{@code sfiomn.legendarysurvivaloverhaul.api.temperature.TemperatureUtil#getWorldTemperature(Level, BlockPos)Z}
 *       returns a float on the LSO scale (FROSTBITE 5, COLD 10, NORMAL 20, HOT 30, HEAT_STROKE 35).</li>
 *   <li>{@code sfiomn.legendarysurvivaloverhaul.api.thirst.ThirstUtil#getCapacityTag(ItemStack)I}
 *       returns the remaining sips of a canteen; {@code CanteenItem.shrinkCapacity(ItemStack)V}
 *       consumes one sip and clears the hydration tag at zero.</li>
 * </ul>
 */
public final class LsoBridge {
    public static final String MODID = "legendarysurvivaloverhaul";
    private static final String TEMPERATURE_UTIL = "sfiomn.legendarysurvivaloverhaul.api.temperature.TemperatureUtil";
    private static final String THIRST_UTIL = "sfiomn.legendarysurvivaloverhaul.api.thirst.ThirstUtil";
    private static final String CANTEEN_ITEM = "sfiomn.legendarysurvivaloverhaul.common.items.drink.CanteenItem";

    private static boolean resolved;
    private static Method getWorldTemperature;
    private static Method getCapacityTag;
    private static Method shrinkCapacity;

    private LsoBridge() {
    }

    public static boolean isLoaded() {
        return ModList.get().isLoaded(MODID);
    }

    private static void resolve() {
        if (resolved) {
            return;
        }
        resolved = true;
        if (!isLoaded()) {
            return;
        }
        try {
            Class<?> temperatureUtil = Class.forName(TEMPERATURE_UTIL);
            getWorldTemperature = temperatureUtil.getMethod("getWorldTemperature", Level.class, BlockPos.class);
        } catch (Throwable ignored) {
            getWorldTemperature = null;
        }
        try {
            Class<?> thirstUtil = Class.forName(THIRST_UTIL);
            getCapacityTag = thirstUtil.getMethod("getCapacityTag", ItemStack.class);
        } catch (Throwable ignored) {
            getCapacityTag = null;
        }
        try {
            Class<?> canteenItem = Class.forName(CANTEEN_ITEM);
            shrinkCapacity = canteenItem.getMethod("shrinkCapacity", ItemStack.class);
        } catch (Throwable ignored) {
            shrinkCapacity = null;
        }
    }

    /** LSO world target temperature at {@code pos} on the LSO scale, or null when unavailable. */
    public static Float worldTemperature(Level level, BlockPos pos) {
        resolve();
        if (getWorldTemperature == null) {
            return null;
        }
        try {
            Object value = getWorldTemperature.invoke(null, level, pos);
            if (value instanceof Float f && Float.isFinite(f)) {
                return f;
            }
        } catch (Throwable ignored) {
            // fail-open: caller falls back to biome temperature
        }
        return null;
    }

    /** Remaining canteen sips, or -1 when LSO/canteen API is unavailable. */
    public static int canteenCapacity(ItemStack stack) {
        resolve();
        if (getCapacityTag == null) {
            return -1;
        }
        try {
            Object value = getCapacityTag.invoke(null, stack);
            if (value instanceof Integer i) {
                return i;
            }
        } catch (Throwable ignored) {
            // fail-open
        }
        return -1;
    }

    /** Consumes one canteen sip. Returns false when the LSO API is unavailable or threw. */
    public static boolean shrinkCanteen(ItemStack stack) {
        resolve();
        if (shrinkCapacity == null) {
            return false;
        }
        try {
            shrinkCapacity.invoke(null, stack);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }
}
