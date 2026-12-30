package companionai;

import companionai.config.CompanionConfig;
import net.neoforged.bus.api.IEventBus;
import net.neoforged.fml.common.Mod;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Phase 1 cold-start companion: a player-model PathfinderMob with bounded pathfinding,
 * hardcore self-preservation reflexes, combat and order goals, a 27-slot inventory and a
 * read-only spatial snapshot sensor. No network API is called in Phase 1.
 */
@Mod(CompanionAiMod.MODID)
public final class CompanionAiMod {
    public static final String MODID = "companionai";
    public static final Logger LOGGER = LoggerFactory.getLogger(MODID);

    public CompanionAiMod(IEventBus modEventBus) {
        CompanionEntities.ENTITY_TYPES.register(modEventBus);
        CompanionConfig.ensureConfigFile();
        LOGGER.info("companion-ai: initialized (Phase 1 cold-start, api_enabled=false)");
    }
}
