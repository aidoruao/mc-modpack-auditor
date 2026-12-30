package companionai.client;

import companionai.CompanionAiMod;
import companionai.CompanionEntities;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.common.EventBusSubscriber;
import net.neoforged.neoforge.client.event.EntityRenderersEvent;

/** Client-only mod-bus wiring: registers CompanionRenderer for companionai:companion. */
@EventBusSubscriber(modid = CompanionAiMod.MODID, value = Dist.CLIENT)
public final class CompanionClientEvents {
    private CompanionClientEvents() {
    }

    @SubscribeEvent
    public static void onRegisterRenderers(EntityRenderersEvent.RegisterRenderers event) {
        event.registerEntityRenderer(CompanionEntities.COMPANION.get(), CompanionRenderer::new);
    }
}
