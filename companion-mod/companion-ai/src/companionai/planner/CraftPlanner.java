package companionai.planner;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Backward-chaining planner over {@link RecipeBook}.
 *
 * <p>Given an inventory (item id -> count) and a target item, it produces the ordered
 * crafting steps and the raw resources that must be gathered. Pure Java, no Minecraft
 * classes, so the same code can be exercised outside the game.
 *
 * <p>Matching rules: a recipe ingredient slot is satisfied by any candidate id. Planks are
 * matched across all plank variants (id ending in "_planks") because a recipe lists every
 * variant; the planner picks the first candidate the inventory actually holds.
 */
public final class CraftPlanner {
    /** One craft to perform: recipe result + how many times. */
    public record Step(String recipeId, String result, int times) {
    }

    /** Output of planning one target. */
    public record Plan(String target, boolean feasible, List<Step> steps, Map<String, Integer> missing) {
    }

    private final RecipeBook book;
    private static final int MAX_DEPTH = 6;

    public CraftPlanner(RecipeBook book) {
        this.book = book;
    }

    /** Plans {@code target} from the given inventory. Never mutates the caller's map. */
    public Plan plan(String target, Map<String, Integer> inventory) {
        Map<String, Integer> inv = new LinkedHashMap<>(inventory);
        List<Step> steps = new ArrayList<>();
        Map<String, Integer> missing = new LinkedHashMap<>();
        boolean ok = this.resolve(target, 1, inv, steps, missing, 0);
        return new Plan(target, ok, steps, missing);
    }

    private boolean resolve(String item, int need, Map<String, Integer> inv,
                            List<Step> steps, Map<String, Integer> missing, int depth) {
        int have = inv.getOrDefault(item, 0);
        if (have >= need) {
            inv.put(item, have - need);
            return true;
        }
        int deficit = need - have;
        inv.put(item, 0);
        if (depth >= MAX_DEPTH) {
            missing.merge(item, deficit, Integer::sum);
            return false;
        }
        List<RecipeBook.Recipe> recipes = this.book.recipesFor(item);
        if (recipes.isEmpty()) {
            missing.merge(item, deficit, Integer::sum);
            return false;
        }
        RecipeBook.Recipe recipe = recipes.get(0);
        int crafts = (deficit + recipe.count() - 1) / recipe.count();
        // Resolve every ingredient first (depth-first) so steps are in dependency order.
        boolean allOk = true;
        for (List<String> candidates : recipe.ingredients()) {
            String pick = this.pickCandidate(candidates, inv);
            int perCraft = 1;
            if (!this.resolve(pick, perCraft * crafts, inv, steps, missing, depth + 1)) {
                allOk = false;
            }
        }
        if (allOk) {
            steps.add(new Step(recipe.id(), recipe.result(), crafts));
            int produced = crafts * recipe.count();
            int leftover = produced - deficit;
            if (leftover > 0) {
                inv.merge(item, leftover, Integer::sum);
            }
            return true;
        }
        return false;
    }

    /** First candidate already in the inventory, else the first candidate (canonical). */
    private String pickCandidate(List<String> candidates, Map<String, Integer> inv) {
        for (String c : candidates) {
            if (inv.getOrDefault(c, 0) > 0) {
                return c;
            }
        }
        return candidates.isEmpty() ? "unknown" : candidates.get(0);
    }
}
