package companionai.command;

import companionai.CompanionAiMod;
import companionai.CompanionEntities;
import companionai.entity.CompanionEntity;
import companionai.sensor.SpatialSnapshot;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.CommandBuildContext;
import net.minecraft.commands.Commands;
import net.minecraft.commands.SharedSuggestionProvider;
import net.minecraft.commands.arguments.item.ItemArgument;
import net.minecraft.commands.arguments.item.ItemInput;
import com.mojang.brigadier.arguments.StringArgumentType;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.common.EventBusSubscriber;
import net.neoforged.neoforge.event.RegisterCommandsEvent;

/**
 * /companion spawn               - spawns a companion at the player, owned by the player.
 * /companion order <follow|guard|hold> - sets the order on the nearest companion (64 blocks);
 *                                   guard anchors at the companion's current block position.
 * /companion status              - prints the full SpatialSnapshot JSON and writes one
 *                                   [AI_COMPANION] log line.
 */
@EventBusSubscriber(modid = CompanionAiMod.MODID)
public final class CompanionCommands {
    public static final double COMMAND_SEARCH_RADIUS = 64.0;

    private CompanionCommands() {
    }

    @SubscribeEvent
    public static void onRegisterCommands(RegisterCommandsEvent event) {
        LiteralArgumentBuilder<CommandSourceStack> root = Commands.literal("companion")
                .then(Commands.literal("spawn").executes(CompanionCommands::spawn))
                .then(Commands.literal("order")
                        .then(Commands.argument("order", StringArgumentType.word())
                                .suggests((context, builder) -> SharedSuggestionProvider.suggest(
                                        new String[] {"follow", "guard", "hold"}, builder))
                                .executes(CompanionCommands::order)))
                .then(Commands.literal("give")
                        .then(Commands.argument("item", ItemArgument.item(event.getBuildContext()))
                                .then(Commands.argument("count", IntegerArgumentType.integer(1, 2304))
                                        .executes(CompanionCommands::give))))
                .then(Commands.literal("take")
                        .then(Commands.argument("item", ItemArgument.item(event.getBuildContext()))
                                .then(Commands.argument("count", IntegerArgumentType.integer(1, 2304))
                                        .executes(CompanionCommands::take))))
                .then(Commands.literal("disarm").executes(CompanionCommands::disarm))
                .then(Commands.literal("status").executes(CompanionCommands::status))
                .then(Commands.literal("dump-recipes").executes(CompanionCommands::dumpRecipes))
                .then(Commands.literal("drill").executes(CompanionCommands::drillStart));
        event.getDispatcher().register(root);
    }

    private static int spawn(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        CommandSourceStack source = context.getSource();
        ServerPlayer player = source.getPlayerOrException();
        ServerLevel level = source.getLevel();
        List<CompanionEntity> existing = level.getEntitiesOfClass(
                CompanionEntity.class,
                new AABB(player.blockPosition()).inflate(256.0),
                entity -> entity.isAlive() && entity.isOwner(player));
        if (!existing.isEmpty()) {
            CompanionAiMod.LOGGER.info("companion-ai: spawn refused: {} living companion(s) already owned",
                    existing.size());
            source.sendFailure(Component.literal(
                    "companion-ai: companion already exists (one per owner)"));
            return 0;
        }
        CompanionEntity companion = CompanionEntities.COMPANION.get().create(level);
        if (companion == null) {
            source.sendFailure(Component.literal("companion-ai: could not create companion entity"));
            return 0;
        }
        companion.moveTo(player.getX(), player.getY(), player.getZ());
        companion.setYRot(player.getYRot());
        companion.setYHeadRot(player.getYRot());
        companion.setOwner(player);
        companion.setOrder(CompanionEntity.Order.FOLLOW);
        companion.setPersistenceRequired();
        companion.giveStartingKit();
        level.addFreshEntity(companion);
        CompanionAiMod.LOGGER.info("companion-ai: spawned companion at {} {} {} (order FOLLOW)",
                String.format(Locale.ROOT, "%.1f", companion.getX()),
                String.format(Locale.ROOT, "%.1f", companion.getY()),
                String.format(Locale.ROOT, "%.1f", companion.getZ()));
        String message = String.format(
                Locale.ROOT,
                "companion-ai: spawned companion at %.1f %.1f %.1f (order FOLLOW)",
                companion.getX(),
                companion.getY(),
                companion.getZ());
        source.sendSuccess(() -> Component.literal(message), true);
        return 1;
    }

    private static int order(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        CommandSourceStack source = context.getSource();
        String raw = StringArgumentType.getString(context, "order").toLowerCase(Locale.ROOT);
        CompanionEntity.Order order = switch (raw) {
            case "follow" -> CompanionEntity.Order.FOLLOW;
            case "guard" -> CompanionEntity.Order.GUARD;
            case "hold" -> CompanionEntity.Order.HOLD;
            default -> null;
        };
        if (order == null) {
            source.sendFailure(Component.literal(
                    "companion-ai: unknown order '" + raw + "' (use follow, guard, or hold)"));
            return 0;
        }
        CompanionEntity companion = nearestCompanion(source);
        if (companion == null) {
            source.sendFailure(Component.literal(
                    "companion-ai: no companion within " + (int) COMMAND_SEARCH_RADIUS + " blocks"));
            return 0;
        }
        companion.setOrder(order);
        companion.getNavigation().stop();
        companion.setTarget(null);
        String where = "";
        if (order == CompanionEntity.Order.GUARD) {
            companion.setGuardAnchor(companion.blockPosition());
            where = " at " + companion.blockPosition().toShortString();
        }
        String message = "companion-ai: order set to " + order.name() + where;
        source.sendSuccess(() -> Component.literal(message), true);
        return 1;
    }

    private static int status(CommandContext<CommandSourceStack> context) {
        CommandSourceStack source = context.getSource();
        CompanionEntity companion = nearestCompanion(source);
        if (companion == null) {
            CompanionAiMod.LOGGER.info("companion-ai: status: no companion within {} blocks",
                    (int) COMMAND_SEARCH_RADIUS);
            source.sendFailure(Component.literal(
                    "companion-ai: no companion within " + (int) COMMAND_SEARCH_RADIUS + " blocks"));
            return 0;
        }
        String json = SpatialSnapshot.captureAndLog(companion, true);
        source.sendSuccess(() -> Component.literal(json), false);
        return 1;
    }

    /**
     * /companion take <item> <count> - removes up to {@code count} of an item from the
     * companion's 27-slot container and drops them at its feet (reversible: the player can
     * pick them up). Used to clear a polluted inventory state before a gather/craft test.
     */
    private static int take(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        CommandSourceStack source = context.getSource();
        CompanionEntity companion = nearestCompanion(source);
        if (companion == null) {
            source.sendFailure(Component.literal(
                    "companion-ai: no companion within " + (int) COMMAND_SEARCH_RADIUS + " blocks"));
            return 0;
        }
        ItemInput item = ItemArgument.getItem(context, "item");
        int count = IntegerArgumentType.getInteger(context, "count");
        ItemStack probe = item.createItemStack(1, true);
        if (probe.isEmpty()) {
            source.sendFailure(Component.literal("companion-ai: could not create item stack"));
            return 0;
        }
        String id = String.valueOf(net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(probe.getItem()));
        var inventory = companion.getCompanionInventory();
        int removed = 0;
        for (int i = 0; i < inventory.getContainerSize() && removed < count; i++) {
            ItemStack stack = inventory.getItem(i);
            if (stack.isEmpty()) {
                continue;
            }
            var key = net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(stack.getItem());
            if (key == null || !key.toString().equals(id)) {
                continue;
            }
            int take = Math.min(count - removed, stack.getCount());
            stack.shrink(take);
            removed += take;
            if (stack.isEmpty()) {
                inventory.setItem(i, ItemStack.EMPTY);
            }
        }
        for (int k = 0; k < removed; k++) {
            companion.spawnAtLocation(item.createItemStack(1, true));
        }
        final int removedFinal = removed;
        CompanionAiMod.LOGGER.info("companion-ai: took {} x{} from companion (dropped at its feet)", id, removedFinal);
        source.sendSuccess(() -> Component.literal("companion-ai: took " + removedFinal + " " + id), true);
        return removedFinal;
    }

    /**
     * /companion disarm - moves the companion's mainhand and offhand back into the 27-slot
     * bag (or drops what does not fit). Used to test CompanionWorkGoal's gather/craft path
     * without waiting for a death.
     */
    private static int disarm(CommandContext<CommandSourceStack> context) {
        CommandSourceStack source = context.getSource();
        CompanionEntity companion = nearestCompanion(source);
        if (companion == null) {
            source.sendFailure(Component.literal(
                    "companion-ai: no companion within " + (int) COMMAND_SEARCH_RADIUS + " blocks"));
            return 0;
        }
        int movedCount = 0;
        for (net.minecraft.world.entity.EquipmentSlot slot : new net.minecraft.world.entity.EquipmentSlot[] {
                net.minecraft.world.entity.EquipmentSlot.MAINHAND,
                net.minecraft.world.entity.EquipmentSlot.OFFHAND}) {
            ItemStack held = companion.getItemBySlot(slot);
            if (held.isEmpty()) {
                continue;
            }
            ItemStack copy = held.copy();
            companion.setItemSlot(slot, ItemStack.EMPTY);
            int leftover = companion.giveItem(copy);
            movedCount += copy.getCount();
            if (leftover > 0) {
                companion.spawnAtLocation(copy.copyWithCount(leftover));
            }
        }
        companion.pauseAutoEquipFor(1200);
        final int moved = movedCount;
        CompanionAiMod.LOGGER.info("companion-ai: disarmed companion ({} item(s) moved; auto-equip paused 1200 ticks)", moved);
        source.sendSuccess(() -> Component.literal("companion-ai: disarmed (" + moved + " item(s))"), true);
        return 1;
    }

    /**
     * /companion give <item> <count> - hands items to the nearest companion (64 blocks) into
     * its 27-slot container. {@code count} is the total stack amount; items beyond the
     * container capacity are reported, not silently dropped.
     */
    private static int give(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        CommandSourceStack source = context.getSource();
        CompanionEntity companion = nearestCompanion(source);
        if (companion == null) {
            source.sendFailure(Component.literal(
                    "companion-ai: no companion within " + (int) COMMAND_SEARCH_RADIUS + " blocks"));
            return 0;
        }
        ItemInput item = ItemArgument.getItem(context, "item");
        int count = IntegerArgumentType.getInteger(context, "count");
        ItemStack stack = item.createItemStack(Math.min(count, 64), true);
        if (stack.isEmpty()) {
            source.sendFailure(Component.literal("companion-ai: could not create item stack"));
            return 0;
        }
        String id = String.valueOf(net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(stack.getItem()));
        int remaining = count;
        int placed = 0;
        while (remaining > 0) {
            int batch = Math.min(remaining, Math.max(1, stack.getMaxStackSize()));
            ItemStack part = item.createItemStack(batch, true);
            int leftover = companion.giveItemAndEquip(part);
            int moved = batch - leftover;
            placed += moved;
            remaining -= moved;
            if (moved == 0) {
                break;
            }
        }
        CompanionAiMod.LOGGER.info("companion-ai: gave {} x{} (placed {}) to companion",
                id, count, placed);
        String message = "companion-ai: gave " + placed + "/" + count + " " + id;
        if (companion != null) {
            source.sendSuccess(() -> Component.literal(message), true);
        }
        return placed;
    }

    /**
     * Exports the live recipe graph (all RecipeHolder entries: id, type, result item id, and
     * per-ingredient candidate item id lists with counts) to
     * <gamedir>/companion-ai/recipes.json, sorted by recipe id for deterministic output.
     */
    private static int dumpRecipes(CommandContext<CommandSourceStack> context) {
        CommandSourceStack source = context.getSource();
        ServerLevel level = source.getLevel();
        var manager = level.getRecipeManager();
        var provider = level.registryAccess();
        List<String> lines = new ArrayList<>();
        List<net.minecraft.world.item.crafting.RecipeHolder<?>> holders =
                new ArrayList<>(manager.getRecipes());
        holders.sort(Comparator.comparing(h -> h.id().toString()));
        for (var holder : holders) {
            var recipe = holder.value();
            var result = recipe.getResultItem(provider);
            if (result.isEmpty()) {
                continue;
            }
            var resultKey = net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(result.getItem());
            var typeKey = net.minecraft.core.registries.BuiltInRegistries.RECIPE_TYPE.getKey(recipe.getType());
            StringBuilder sb = new StringBuilder();
            sb.append("{\"id\":\"").append(esc(holder.id().toString())).append("\"")
                    .append(",\"type\":\"").append(esc(typeKey == null ? "" : typeKey.toString())).append("\"")
                    .append(",\"result\":\"").append(esc(resultKey == null ? "" : resultKey.toString())).append("\"")
                    .append(",\"count\":").append(result.getCount())
                    .append(",\"ingredients\":[");
            var ingredients = recipe.getIngredients();
            for (int i = 0; i < ingredients.size(); i++) {
                if (i > 0) sb.append(',');
                sb.append('[');
                ItemStack[] items = ingredients.get(i).getItems();
                for (int k = 0; k < items.length; k++) {
                    if (k > 0) sb.append(',');
                    var key = net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(items[k].getItem());
                    sb.append('"').append(esc(key == null ? "" : key.toString())).append('"');
                }
                sb.append(']');
            }
            sb.append("]}");
            lines.add(sb.toString());
        }
        String json = "[" + String.join(",", lines) + "]\n";
        java.nio.file.Path out = net.neoforged.fml.loading.FMLPaths.GAMEDIR.get().resolve("companion-ai").resolve("recipes.json");
        try {
            java.nio.file.Files.createDirectories(out.getParent());
            java.nio.file.Files.writeString(out, json, java.nio.charset.StandardCharsets.UTF_8);
        } catch (java.io.IOException e) {
            source.sendFailure(Component.literal("companion-ai: could not write recipes.json: " + e));
            return 0;
        }
        final int count = lines.size();
        source.sendSuccess(() -> Component.literal(
                "companion-ai: wrote " + count + " recipes to " + out), true);
        return count;
    }

    // ----- one-command unpaused drill (zero alt-tab; server-thread scheduler) ------------

    private static int drillStep;
    private static long drillNextWallMs;
    private static long drillStartMs;
    private static String drillWorld;

    private static int drillStart(CommandContext<CommandSourceStack> context) {
        CommandSourceStack source = context.getSource();
        ServerLevel level = source.getLevel();
        drillStep = 1;
        drillStartMs = System.currentTimeMillis();
        drillNextWallMs = drillStartMs + 2000L;
        drillWorld = level.dimension().location().toString();
        source.sendSuccess(() -> Component.literal(
                "companion-ai: drill scheduled in " + drillWorld
                        + " (spawn, 4 zombies, 80 s profile, status)"), true);
        return 1;
    }

    /** Server-tick driven drill: runs every command on the server thread by game tick, no pauses. */
    public static void tickDrill(net.minecraft.server.MinecraftServer server) {
        if (drillStep < 1 || drillWorld == null) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now < drillNextWallMs) {
            return;
        }
        CommandSourceStack cs = server.createCommandSourceStack().withSuppressedOutput().withPermission(4);
        CompanionAiMod.LOGGER.info("companion-ai: drill step {}", drillStep);
        switch (drillStep) {
            case 1 -> {
                run(server, cs, "execute as @p at @p run companion spawn");
                drillNextWallMs = now + 1000L;
                drillStep = 2;
            }
            case 2 -> {
                run(server, cs, "execute at @p run summon minecraft:zombie ~8 ~ ~");
                run(server, cs, "execute at @p run summon minecraft:zombie ~-6 ~ 2");
                run(server, cs, "execute at @p run summon minecraft:zombie ~2 ~ 6");
                run(server, cs, "execute at @p run summon minecraft:zombie ~-3 ~ -5");
                drillNextWallMs = now + 1000L;
                drillStep = 3;
            }
            case 3 -> {
                run(server, cs, "spark profiler start --timeout 80 --save-to-file --thread *");
                drillNextWallMs = now + 82000L; // 80 s profile + 2 s settle
                drillStep = 4;
            }
            case 4 -> {
                // Status fires only after spark has stopped and its profile file exists
                // (the fixed 82 s timer raced the save: 01:16:13 status vs 01:16:17 stop).
                String profile = newestProfile(drillStartMs);
                if (profile == null && now - drillStartMs < 150000L) {
                    drillNextWallMs = now + 1000L; // keep polling; world tick keeps running
                    CompanionAiMod.LOGGER.info("companion-ai: drill waiting for spark profile ({} s elapsed)",
                            (now - drillStartMs) / 1000L);
                    return;
                }
                run(server, cs, "execute as @p at @p run companion status");
                CompanionAiMod.LOGGER.info("companion-ai: drill status after profile saved ({})",
                        profile == null ? "timeout" : profile);
                drillNextWallMs = now + 1000L;
                drillStep = 0;
                drillWorld = null;
            }
            default -> {
                drillStep = 0;
                drillWorld = null;
            }
        }
    }

    /** Newest *.sparkprofile in <gamedir>/config/spark written at/after {@code sinceMs}, or null. */
    private static String newestProfile(long sinceMs) {
        java.nio.file.Path dir = net.neoforged.fml.loading.FMLPaths.GAMEDIR.get().resolve("config").resolve("spark");
        if (!java.nio.file.Files.isDirectory(dir)) {
            return null;
        }
        String bestName = null;
        long bestMtime = Long.MIN_VALUE;
        try (var stream = java.nio.file.Files.list(dir)) {
            for (java.nio.file.Path p : stream.toList()) {
                String name = p.getFileName().toString();
                if (!name.endsWith(".sparkprofile")) {
                    continue;
                }
                long mtime = java.nio.file.Files.getLastModifiedTime(p).toMillis();
                if (mtime >= sinceMs && mtime > bestMtime) {
                    bestMtime = mtime;
                    bestName = name;
                }
            }
        } catch (java.io.IOException e) {
            return null;
        }
        return bestName;
    }

    private static void run(net.minecraft.server.MinecraftServer server, CommandSourceStack cs, String command) {
        try {
            server.getCommands().performPrefixedCommand(cs, command);
        } catch (Throwable t) {
            CompanionAiMod.LOGGER.warn("companion-ai: drill command failed: {} -> {}", command, t.toString());
        }
    }

    private static String esc(String value) {
        return value.replace("\\", "\\\\").replace("\"", "\\\"");
    }

    private static CompanionEntity nearestCompanion(CommandSourceStack source) {
        Vec3 position = source.getPosition();
        double r = COMMAND_SEARCH_RADIUS;
        AABB box = new AABB(position.x - r, position.y - r, position.z - r, position.x + r, position.y + r, position.z + r);
        List<CompanionEntity> found = new ArrayList<>(
                source.getLevel().getEntitiesOfClass(CompanionEntity.class, box, Entity::isAlive));
        found.sort(Comparator.<CompanionEntity>comparingDouble(entity -> entity.distanceToSqr(position))
                .thenComparingInt(Entity::getId));
        return found.isEmpty() ? null : found.get(0);
    }
}
