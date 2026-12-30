package companionai.config;

import companionai.CompanionAiMod;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.neoforged.fml.loading.FMLPaths;

/**
 * Phase 1 config stub: writes config/companion-ai.json on first launch and exposes a
 * minimal flat-object reader for the Phase 2 API hook. The file content is written
 * byte-for-byte as the documented stub; no network call is made here.
 */
public final class CompanionConfig {
    public static final String FILE_NAME = "companion-ai.json";
    public static final String DEFAULT_JSON =
            "{ \"api_enabled\": false, \"api_url\": \"https://api.deepseek.com/v1/chat/completions\","
                    + " \"model\": \"deepseek-chat\", \"decision_cooldown_ticks\": 60,"
                    + " \"targetable_by_mobs\": false }\n";

    private static final Pattern API_ENABLED = Pattern.compile("\"api_enabled\"\\s*:\\s*(true|false)");
    private static final Pattern API_URL = Pattern.compile("\"api_url\"\\s*:\\s*\"([^\"]*)\"");
    private static final Pattern MODEL = Pattern.compile("\"model\"\\s*:\\s*\"([^\"]*)\"");
    private static final Pattern COOLDOWN = Pattern.compile("\"decision_cooldown_ticks\"\\s*:\\s*(-?\\d+)");
    private static final Pattern TARGETABLE = Pattern.compile("\"targetable_by_mobs\"\\s*:\\s*(true|false)");

    public record Settings(boolean apiEnabled, String apiUrl, String model, int decisionCooldownTicks,
                           boolean targetableByMobs) {
    }

    private CompanionConfig() {
    }

    public static Path configPath() {
        return FMLPaths.CONFIGDIR.get().resolve(FILE_NAME);
    }

    /** Writes the stub file when it does not exist. Never overwrites an existing file. */
    public static void ensureConfigFile() {
        Path path = configPath();
        try {
            if (Files.notExists(path)) {
                Path parent = path.getParent();
                if (parent != null) {
                    Files.createDirectories(parent);
                }
                Files.writeString(path, DEFAULT_JSON, StandardCharsets.UTF_8);
                CompanionAiMod.LOGGER.info("companion-ai: wrote default config {}", path);
            }
        } catch (IOException e) {
            CompanionAiMod.LOGGER.warn("companion-ai: could not write default config {}: {}", path, e.toString());
        }
    }

    private static volatile Settings cached;

    /**
     * Cached settings for per-entity call sites (EntityJoinLevel fires for every entity).
     * Spark profile 2026-12-29 16:56:43 showed CompanionConfig#load 52 ms of file I/O from
     * CompanionEvents#onEntityJoinLevel; read the file once per process instead.
     */
    public static Settings cached() {
        Settings local = cached;
        if (local == null) {
            local = load();
            cached = local;
        }
        return local;
    }

    /** Reads the flat stub object; missing or unreadable values fall back to the defaults. */
    public static Settings load() {
        Path path = configPath();
        String text = DEFAULT_JSON;
        try {
            if (Files.exists(path)) {
                text = Files.readString(path, StandardCharsets.UTF_8);
            }
        } catch (IOException e) {
            CompanionAiMod.LOGGER.warn("companion-ai: could not read config {}: {}", path, e.toString());
        }
        return new Settings(
                Boolean.parseBoolean(group(text, API_ENABLED, "false")),
                group(text, API_URL, "https://api.deepseek.com/v1/chat/completions"),
                group(text, MODEL, "deepseek-chat"),
                parseInt(group(text, COOLDOWN, "60"), 60),
                Boolean.parseBoolean(group(text, TARGETABLE, "false")));
    }

    private static String group(String text, Pattern pattern, String fallback) {
        Matcher matcher = pattern.matcher(text);
        return matcher.find() ? matcher.group(1) : fallback;
    }

    private static int parseInt(String value, int fallback) {
        try {
            return Integer.parseInt(value);
        } catch (NumberFormatException e) {
            return fallback;
        }
    }
}
