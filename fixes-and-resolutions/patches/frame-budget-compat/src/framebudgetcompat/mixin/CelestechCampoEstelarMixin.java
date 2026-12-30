package framebudgetcompat.mixin;

import framebudgetcompat.sky.CelestechSkyAsync;
import net.minecraft.client.multiplayer.ClientLevel;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

/**
 * v2.0.0 Target A: the star-dome consumer (CampoEstelar.lambda$dibujar$1) now runs on an
 * FbcWorkerPool thread. The only render-thread state it reads is
 * ClientLevel#getRainLevel(partialTick) (one call in lambda$dibujar$1) and
 * CompatShaders.packActivo() (once per star in pintarEstrella, once in viaLactea).
 * Both values are captured on the render thread in CelestechSkyAsync.accept before submit and
 * exposed through volatiles; the redirects here return those captured values so the worker
 * never touches ClientLevel or the Iris API.
 *
 * Descriptors verified with javap -s on mods/celestech-0.1.14-alpha-1.21.1-neoforge.jar:
 *   pintarEstrella(Sprites, Vec3, FFFFFIBFFF)V
 *   viaLactea(Sprites, Matrix3f, Matrix4f, FFF)V
 *   lambda$dibujar$1(FLorg/joml/Matrix3f;Lorg/joml/Matrix4f;FFZFFLnet/minecraft/client/multiplayer/ClientLevel;FFFDLnet/minecraft/world/phys/Vec3;Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;)V
 * (v2.0.0 shipped with the lambda descriptor missing two F's -> mixin apply failed at mod
 *  construction; fixed in the 2.0.0 hotfix, see handlers below.)
 */
@Mixin(targets = "com.crist.celestech.cliente.cielo.CampoEstelar", remap = false)
public abstract class CelestechCampoEstelarMixin {
    @Redirect(
            method = "pintarEstrella(Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;Lnet/minecraft/world/phys/Vec3;FFFFFIBFFF)V",
            at = @At(value = "INVOKE", target = "Lcom/crist/celestech/cliente/comun/CompatShaders;packActivo()Z"),
            remap = false)
    private static boolean fbc$packPintarEstrella() {
        return CelestechSkyAsync.packActivo();
    }

    @Redirect(
            method = "viaLactea(Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;Lorg/joml/Matrix3f;Lorg/joml/Matrix4f;FFF)V",
            at = @At(value = "INVOKE", target = "Lcom/crist/celestech/cliente/comun/CompatShaders;packActivo()Z"),
            remap = false)
    private static boolean fbc$packViaLactea() {
        return CelestechSkyAsync.packActivo();
    }

    @Redirect(
            method = "lambda$dibujar$1(FLorg/joml/Matrix3f;Lorg/joml/Matrix4f;FFZFFLnet/minecraft/client/multiplayer/ClientLevel;FFFDLnet/minecraft/world/phys/Vec3;Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;)V",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/client/multiplayer/ClientLevel;getRainLevel(F)F"),
            remap = false)
    private static float fbc$rainLevel(ClientLevel level, float partialTick) {
        return CelestechSkyAsync.rainLevel();
    }
}
