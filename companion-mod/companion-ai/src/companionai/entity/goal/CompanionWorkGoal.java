package companionai.entity.goal;

import companionai.CompanionAiMod;
import companionai.entity.CompanionEntity;
import companionai.entity.ThreatClassifier;
import companionai.planner.CraftPlanner;
import companionai.planner.RecipeBook;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;

/**
 * Idle-time logistics (priority 5, below combat/order): when no hostile is within 16 blocks,
 * the companion works toward a weapon.
 *
 * <ol>
 *   <li>If a weapon is already in the mainhand, nothing to do.</li>
 *   <li>Load {@code <gamedir>/companion-ai/recipes.json}; plan {@code minecraft:wooden_sword}
 *       with {@link CraftPlanner}. If the plan is feasible, execute its steps one at a time:
 *       consume one candidate per ingredient slot, add the result stack, log
 *       {@code companion-ai: craft <recipeId> -> <result> x<n>}.</li>
 *   <li>Otherwise chop the nearest LOGS block within 8 blocks (destroyBlock without drops,
 *       then add the log item to the 27-slot container), log
 *       {@code companion-ai: gathered <blockId>}.</li>
 * </ol>
 *
 * <p>The planner is pure Java (no Minecraft types) so its ordering can be tested outside the
 * game; this goal is the thin in-world executor.
 */
public class CompanionWorkGoal extends Goal {
    public static final double SAFE_WORK_RADIUS = 16.0;
    public static final double LOG_SEARCH_RADIUS = 8.0;
    public static final double REACH = 3.0;
    public static final String WEAPON_TARGET = "minecraft:wooden_sword";
    public static final int ACTION_INTERVAL = 20;

    private final CompanionEntity companion;
    private RecipeBook book;
    private boolean bookTried;
    private int cooldown;
    private BlockPos currentLog;
    /** Cached log search result + tick it was computed; the scan is 17x7x17 blocks. */
    private BlockPos cachedLog;
    private long cachedLogTick = Long.MIN_VALUE;
    public static final int LOG_SCAN_INTERVAL = 20;

    public CompanionWorkGoal(CompanionEntity companion) {
        this.companion = companion;
        this.setFlags(EnumSet.of(Goal.Flag.MOVE, Goal.Flag.LOOK));
    }

    private boolean safe() {
        return ThreatClassifier.nearbyHostiles(this.companion.level(), this.companion, SAFE_WORK_RADIUS).isEmpty();
    }

    private boolean needsWeapon() {
        return !CompanionEntity.isWeapon(this.companion.getMainHandItem());
    }

    @Override
    public boolean canUse() {
        return this.needsWeapon() && this.safe()
                && (this.findLog() != null || this.canCraftSomething());
    }

    @Override
    public boolean canContinueToUse() {
        return this.needsWeapon() && this.safe();
    }

    /** Gate reason for [AI_COMPANION] diagnostics; never throws. */
    public String gateReason() {
        if (!this.needsWeapon()) {
            return "OK_ARMED";
        }
        if (!this.safe()) {
            return "HOSTILES_IN_16";
        }
        if (this.findLog() == null && !this.canCraftSomething()) {
            return "NO_LOGS_IN_8";
        }
        return "OK";
    }

    @Override
    public void start() {
        this.cooldown = 0;
        this.currentLog = null;
    }

    @Override
    public void stop() {
        this.companion.getNavigation().stop();
        this.currentLog = null;
    }

    private RecipeBook book() {
        if (!this.bookTried) {
            this.bookTried = true;
            Path path = net.neoforged.fml.loading.FMLPaths.GAMEDIR.get().resolve("companion-ai").resolve("recipes.json");
            if (Files.exists(path)) {
                try {
                    this.book = RecipeBook.load(path);
                    CompanionAiMod.LOGGER.info("companion-ai: planner loaded {} craftable results from {}",
                            this.book.size(), path);
                } catch (Exception e) {
                    CompanionAiMod.LOGGER.warn("companion-ai: planner could not read recipes.json: {}", e.toString());
                }
            }
        }
        return this.book;
    }

    private boolean canCraftSomething() {
        RecipeBook b = this.book();
        if (b == null) {
            return false;
        }
        CraftPlanner planner = new CraftPlanner(b);
        CraftPlanner.Plan plan = planner.plan(WEAPON_TARGET, this.inventoryMap());
        return plan.feasible() && !plan.steps().isEmpty();
    }

    private Map<String, Integer> inventoryMap() {
        Map<String, Integer> map = new java.util.LinkedHashMap<>();
        for (int i = 0; i < this.companion.getCompanionInventory().getContainerSize(); i++) {
            ItemStack s = this.companion.getCompanionInventory().getItem(i);
            if (!s.isEmpty()) {
                var key = BuiltInRegistries.ITEM.getKey(s.getItem());
                if (key != null) {
                    map.merge(key.toString(), s.getCount(), Integer::sum);
                }
            }
        }
        return map;
    }

    @Override
    public void tick() {
        if (--this.cooldown > 0) {
            return;
        }
        this.cooldown = ACTION_INTERVAL;
        RecipeBook b = this.book();
        if (b != null) {
            CraftPlanner.Plan plan = new CraftPlanner(b).plan(WEAPON_TARGET, this.inventoryMap());
            if (plan.feasible() && !plan.steps().isEmpty()) {
                this.execute(b, plan.steps().get(0));
                return;
            }
        }
        BlockPos log = this.findLog();
        if (log == null) {
            this.companion.getNavigation().stop();
            return;
        }
        double dist = Math.sqrt(this.companion.distanceToSqr(log.getX() + 0.5, log.getY() + 0.5, log.getZ() + 0.5));
        if (dist <= REACH) {
            BlockStateInfo info = this.harvest(log);
            if (info != null) {
                CompanionAiMod.LOGGER.info("companion-ai: gathered {} (bag now {} logs)",
                        info.id, this.countLogs());
                this.currentLog = null;
                this.companion.getNavigation().stop();
            }
        } else {
            if (!log.equals(this.currentLog)) {
                this.currentLog = log;
            }
            this.companion.getNavigation().moveTo(log.getX() + 0.5, log.getY(), log.getZ() + 0.5, 1.0);
        }
    }

    private record BlockStateInfo(String id) {
    }

    private BlockStateInfo harvest(BlockPos pos) {
        Level level = this.companion.level();
        var state = level.getBlockState(pos);
        if (!state.is(BlockTags.LOGS)) {
            return null;
        }
        var key = BuiltInRegistries.BLOCK.getKey(state.getBlock());
        String id = key == null ? "unknown" : key.toString();
        Item item = state.getBlock().asItem();
        // destroyBlock(pos, drop=false) removes the block without spawning an item entity; the
        // drop is added straight into the companion's container (deterministic, no item-pickup
        // goal needed).
        if (!level.destroyBlock(pos, false, this.companion, 0)) {
            return null;
        }
        if (item != null && item != net.minecraft.world.item.Items.AIR) {
            this.companion.giveItem(new ItemStack(item, 1));
        }
        return new BlockStateInfo(id);
    }

    private void execute(RecipeBook book, CraftPlanner.Step step) {
        var recipe = book.recipesFor(step.result()).stream()
                .filter(r -> r.id().equals(step.recipeId())).findFirst().orElse(null);
        if (recipe == null) {
            return;
        }
        // Consume one candidate item per ingredient slot from the container.
        for (List<String> candidates : recipe.ingredients()) {
            if (!this.consumeOneOf(candidates)) {
                CompanionAiMod.LOGGER.warn("companion-ai: craft {} aborted: missing ingredient from {}",
                        recipe.id(), candidates);
                return;
            }
        }
        Item resultItem = BuiltInRegistries.ITEM.get(net.minecraft.resources.ResourceLocation.tryParse(recipe.result()));
        if (resultItem == null || resultItem == net.minecraft.world.item.Items.AIR) {
            return;
        }
        this.companion.giveItemAndEquip(new ItemStack(resultItem, recipe.count()));
        CompanionAiMod.LOGGER.info("companion-ai: craft {} -> {} x{}", recipe.id(), recipe.result(), recipe.count());
    }

    private boolean consumeOneOf(List<String> candidates) {
        for (String candidate : candidates) {
            for (int i = 0; i < this.companion.getCompanionInventory().getContainerSize(); i++) {
                ItemStack stack = this.companion.getCompanionInventory().getItem(i);
                if (stack.isEmpty()) {
                    continue;
                }
                var key = BuiltInRegistries.ITEM.getKey(stack.getItem());
                if (key != null && key.toString().equals(candidate)) {
                    stack.shrink(1);
                    if (stack.isEmpty()) {
                        this.companion.getCompanionInventory().setItem(i, ItemStack.EMPTY);
                    }
                    return true;
                }
            }
        }
        return false;
    }

    private int countLogs() {
        int n = 0;
        for (int i = 0; i < this.companion.getCompanionInventory().getContainerSize(); i++) {
            ItemStack s = this.companion.getCompanionInventory().getItem(i);
            if (s.isEmpty()) {
                continue;
            }
            var key = BuiltInRegistries.ITEM.getKey(s.getItem());
            if (key != null && key.getPath().endsWith("_log")) {
                n += s.getCount();
            }
        }
        return n;
    }

    private BlockPos findLog() {
        long now = this.companion.level().getGameTime();
        if (this.cachedLogTick != Long.MIN_VALUE
                && now - this.cachedLogTick < LOG_SCAN_INTERVAL) {
            return this.cachedLog;
        }
        this.cachedLog = this.scanLog();
        this.cachedLogTick = now;
        return this.cachedLog;
    }

    private BlockPos scanLog() {
        Level level = this.companion.level();
        BlockPos origin = this.companion.blockPosition();
        int r = (int) LOG_SEARCH_RADIUS;
        BlockPos best = null;
        double bestDist = Double.MAX_VALUE;
        for (int dx = -r; dx <= r; dx++) {
            for (int dz = -r; dz <= r; dz++) {
                for (int dy = -3; dy <= 3; dy++) {
                    BlockPos p = origin.offset(dx, dy, dz);
                    if (!level.getBlockState(p).is(BlockTags.LOGS)) {
                        continue;
                    }
                    double d = this.companion.distanceToSqr(p.getX() + 0.5, p.getY() + 0.5, p.getZ() + 0.5);
                    if (d < bestDist) {
                        bestDist = d;
                        best = p;
                    }
                }
            }
        }
        return best;
    }

    /** Unused-player guard kept for symmetry with other goals. */
    public Player ownerOrNull() {
        return this.companion.getOwnerPlayer();
    }
}
