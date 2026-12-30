package companionai.planner;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Recipe index built from <gamedir>/companion-ai/recipes.json (written by
 * /companion dump-recipes). Pure data: no Minecraft classes, unit-testable outside the game.
 *
 * <p>Format per entry: {"id","type","result","count","ingredients":[[candidate ids]...]}.
 * Only crafting recipes (type minecraft:crafting) are indexed for the planner.
 */
public final class RecipeBook {
    public record Recipe(String id, String result, int count, List<List<String>> ingredients) {
    }

    private final Map<String, List<Recipe>> byResult = new HashMap<>();

    public static RecipeBook load(Path file) throws java.io.IOException {
        String json = Files.readString(file, StandardCharsets.UTF_8);
        JsonArray array = JsonParser.parseString(json).getAsJsonArray();
        RecipeBook book = new RecipeBook();
        for (JsonElement element : array) {
            if (!element.isJsonObject()) {
                continue;
            }
            JsonObject obj = element.getAsJsonObject();
            String type = obj.has("type") ? obj.get("type").getAsString() : "";
            if (!type.equals("minecraft:crafting")) {
                continue;
            }
            String id = obj.get("id").getAsString();
            String result = obj.get("result").getAsString();
            int count = obj.has("count") ? obj.get("count").getAsInt() : 1;
            List<List<String>> ingredients = new ArrayList<>();
            JsonArray ing = obj.getAsJsonArray("ingredients");
            for (JsonElement slot : ing) {
                List<String> candidates = new ArrayList<>();
                if (slot.isJsonArray()) {
                    for (JsonElement cand : slot.getAsJsonArray()) {
                        candidates.add(cand.getAsString());
                    }
                }
                ingredients.add(candidates);
            }
            book.byResult.computeIfAbsent(result, k -> new ArrayList<>())
                    .add(new Recipe(id, result, count, ingredients));
        }
        for (List<Recipe> list : book.byResult.values()) {
            // Prefer fewer ingredient slots, then stable id order.
            list.sort(Comparator.<Recipe>comparingInt(r -> r.ingredients().size()).thenComparing(Recipe::id));
        }
        return book;
    }

    public List<Recipe> recipesFor(String result) {
        return this.byResult.getOrDefault(result, List.of());
    }

    public int size() {
        return this.byResult.size();
    }
}
