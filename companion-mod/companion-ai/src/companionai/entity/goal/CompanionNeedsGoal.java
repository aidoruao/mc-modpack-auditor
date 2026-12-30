package companionai.entity.goal;

import companionai.compat.LsoBridge;
import companionai.entity.CompanionEntity;
import companionai.CompanionAiMod;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.component.DataComponents;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.food.FoodProperties;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.alchemy.PotionContents;
import net.minecraft.world.item.alchemy.Potions;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;

/**
 * Priority-2 survival-needs goal: eat when hungry, drink when thirsty, seek shelter when
 * body temperature is outside the comfortable band.
 *
 * <p>Thresholds: hunger &lt; 14.0 (eat), hydration &lt; 14.0 (drink), bodyTemp &lt; 10.0 (COLD)
 * or &gt; 30.0 (HOT). Drinking uses LSO's canteen API through {@link LsoBridge} when the
 * canteen carries a capacity tag (javap-verified), else a water bottle / potion; eating uses
 * the item's {@code DataComponents.FOOD} component. Every action is fail-open and returns
 * true only when the state actually changed.
 */
public class CompanionNeedsGoal extends Goal {
    public static final double HUNGER_THRESHOLD = 14.0;
    public static final double HYDRATION_THRESHOLD = 14.0;
    public static final double COLD_THRESHOLD = 10.0;
    public static final double HOT_THRESHOLD = 30.0;
    public static final int ACTION_COOLDOWN_TICKS = 20;
    public static final int SHELTER_SEARCH_RADIUS = 6;

    private final CompanionEntity companion;
    private int cooldown;
    /** Throttles the diagnostic lines to one per 20 s per need (was one per second). */
    private long lastEatLogMs;
    private long lastDrinkLogMs;
    private boolean lastEatOk;
    private boolean lastDrinkOk;

    public CompanionNeedsGoal(CompanionEntity companion) {
        this.companion = companion;
        // No control flags: this goal must never preempt survival (priority 0), combat or
        // order goals through GoalSelector's flag locks. Eating/drinking is instant; shelter
        // movement only runs when no combat target is active (see seekWarmth/seekShade).
    }

    @Override
    public boolean canUse() {
        return companion.getHunger() < HUNGER_THRESHOLD
                || companion.getHydration() < HYDRATION_THRESHOLD
                || companion.getBodyTemp() < COLD_THRESHOLD
                || companion.getBodyTemp() > HOT_THRESHOLD;
    }

    @Override
    public boolean canContinueToUse() {
        return this.canUse();
    }

    @Override
    public boolean requiresUpdateEveryTick() {
        return true;
    }

    @Override
    public void tick() {
        if (--this.cooldown > 0) {
            return;
        }
        this.cooldown = ACTION_COOLDOWN_TICKS;
        if (this.companion.getHunger() < HUNGER_THRESHOLD) {
            boolean ate = this.consumeFood();
            if (ate || shouldLog(this.lastEatLogMs, ate, this.lastEatOk)) {
                CompanionAiMod.LOGGER.info("companion-ai: needs eat attempted={} hunger={} bag=[{}]",
                        ate, fmt(this.companion.getHunger()), bagSummary());
                this.lastEatLogMs = System.currentTimeMillis();
                this.lastEatOk = ate;
            }
            if (ate) {
                return;
            }
        }
        if (this.companion.getHydration() < HYDRATION_THRESHOLD) {
            boolean drank = this.consumeWater();
            if (drank || shouldLog(this.lastDrinkLogMs, drank, this.lastDrinkOk)) {
                CompanionAiMod.LOGGER.info("companion-ai: needs drink attempted={} hydration={} bag=[{}]",
                        drank, fmt(this.companion.getHydration()), bagSummary());
                this.lastDrinkLogMs = System.currentTimeMillis();
                this.lastDrinkOk = drank;
            }
            if (drank) {
                return;
            }
        }
        if (this.companion.getTarget() != null || this.companion.getVehicle() != null) {
            return;
        }
        if (this.companion.getBodyTemp() < COLD_THRESHOLD) {
            this.seekWarmth();
        } else if (this.companion.getBodyTemp() > HOT_THRESHOLD) {
            this.seekShade();
        }
    }

    /** Log on the first attempt, on a result change, or at most every 20 s while failing. */
    private static boolean shouldLog(long lastMs, boolean ok, boolean lastOk) {
        if (lastMs == 0L || ok != lastOk) {
            return true;
        }
        return System.currentTimeMillis() - lastMs >= 20000L;
    }

    private static String fmt(double v) {
        return String.format(java.util.Locale.ROOT, "%.1f", v);
    }

    /** Inventory ids with counts, for the needs log line (diagnostic only). */
    private String bagSummary() {
        SimpleContainer inventory = this.companion.getCompanionInventory();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < inventory.getContainerSize(); i++) {
            ItemStack stack = inventory.getItem(i);
            if (stack.isEmpty()) {
                continue;
            }
            if (sb.length() > 0) {
                sb.append(", ");
            }
            var key = net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(stack.getItem());
            sb.append(key == null ? "?" : key.toString()).append(" x").append(stack.getCount());
        }
        return sb.toString();
    }

    /** Eats the first food item in the 27-slot container. Returns true when eaten. */
    private boolean consumeFood() {
        SimpleContainer inventory = this.companion.getCompanionInventory();
        for (int i = 0; i < inventory.getContainerSize(); i++) {
            ItemStack stack = inventory.getItem(i);
            if (stack.isEmpty()) {
                continue;
            }
            FoodProperties food = stack.getFoodProperties(this.companion);
            if (food == null) {
                continue;
            }
            ItemStack remainder = stack.finishUsingItem(this.companion.level(), this.companion);
            inventory.setItem(i, remainder);
            this.companion.addHunger(food.nutrition());
            this.companion.addSaturation(food.saturation() * 2.0);
            this.companion.heal(Math.min(food.nutrition(), 1.0F));
            return true;
        }
        return false;
    }

    /** Drinks from a canteen / water bottle in the container. Returns true when drank. */
    private boolean consumeWater() {
        SimpleContainer inventory = this.companion.getCompanionInventory();
        for (int i = 0; i < inventory.getContainerSize(); i++) {
            ItemStack stack = inventory.getItem(i);
            if (stack.isEmpty()) {
                continue;
            }
            // LSO canteen: capacity tag > 0 and a hydration enum tag (javap: CanteenItem.canDrink)
            int capacity = LsoBridge.canteenCapacity(stack);
            if (capacity > 0) {
                if (LsoBridge.shrinkCanteen(stack)) {
                    this.companion.addHydration(4.0);
                    this.companion.addSaturation(1.0);
                    return true;
                }
            }
            if (stack.is(Items.POTION)) {
                PotionContents contents = stack.get(DataComponents.POTION_CONTENTS);
                if (contents != null && contents.potion().map(holder -> holder.is(Potions.WATER)).orElse(false)) {
                    stack.shrink(1);
                    this.companion.addHydration(4.0);
                    return true;
                }
            }
            if (isWaterBottle(stack)) {
                stack.shrink(1);
                this.companion.addHydration(4.0);
                return true;
            }
        }
        return false;
    }

    private static boolean isWaterBottle(ItemStack stack) {
        var key = net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(stack.getItem());
        if (key == null) {
            return false;
        }
        return companionai.compat.ModCompat.isWaterItemId(key.toString());
    }

    /** Cold: move toward the nearest campfire or warm/indoor spot within radius. */
    private void seekWarmth() {
        Level level = this.companion.level();
        BlockPos origin = this.companion.blockPosition();
        BlockPos best = null;
        double bestDist = Double.MAX_VALUE;
        for (int dx = -SHELTER_SEARCH_RADIUS; dx <= SHELTER_SEARCH_RADIUS; dx++) {
            for (int dz = -SHELTER_SEARCH_RADIUS; dz <= SHELTER_SEARCH_RADIUS; dz++) {
                for (int dy = -2; dy <= 2; dy++) {
                    BlockPos pos = origin.offset(dx, dy, dz);
                    BlockState state = level.getBlockState(pos);
                    if (state.is(Blocks.CAMPFIRE) || state.is(Blocks.SOUL_CAMPFIRE) || state.is(Blocks.TORCH)
                            || state.is(Blocks.WALL_TORCH) || state.is(Blocks.LAVA)) {
                        double d = this.companion.distanceToSqr(pos.getX() + 0.5, pos.getY() + 0.5, pos.getZ() + 0.5);
                        if (d < bestDist) {
                            bestDist = d;
                            best = pos;
                        }
                    }
                }
            }
        }
        if (best != null) {
            Vec3 target = new Vec3(best.getX() + 0.5, best.getY(), best.getZ() + 0.5);
            this.companion.getNavigation().moveTo(target.x, target.y, target.z, 1.1);
            return;
        }
        // no heat source nearby: move out of open sky toward a covered column
        for (Direction dir : Direction.Plane.HORIZONTAL) {
            BlockPos probe = origin.relative(dir, 3);
            if (!level.canSeeSky(probe.above()) && level.getBlockState(probe).isAir()) {
                this.companion.getNavigation().moveTo(probe.getX() + 0.5, probe.getY(), probe.getZ() + 0.5, 1.1);
                return;
            }
        }
    }

    /** Hot: move into shade or out of the open sun. */
    private void seekShade() {
        Level level = this.companion.level();
        BlockPos origin = this.companion.blockPosition();
        if (!level.canSeeSky(origin.above())) {
            return;
        }
        for (Direction dir : Direction.Plane.HORIZONTAL) {
            BlockPos probe = origin.relative(dir, 3);
            if (!level.canSeeSky(probe.above()) && level.getBlockState(probe).isAir()) {
                this.companion.getNavigation().moveTo(probe.getX() + 0.5, probe.getY(), probe.getZ() + 0.5, 1.1);
                return;
            }
        }
    }
}
