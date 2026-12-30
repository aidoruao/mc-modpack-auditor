package framebudgetcompat.mixin;

import framebudgetcompat.sky.CelestechSkyAsync;
import java.util.List;
import java.util.function.Consumer;
import org.joml.Matrix4f;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Coerce;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.Mixin;

/**
 * v2.0.0 Target A: redirects inside celestech DibujoCielo's private
 * sprites(Matrix4f, Matrix4f, Consumer&lt;Sprites&gt;) method:
 *   - Consumer.accept(sprites): CampoEstelar$lambda consumers are submitted to FbcWorkerPool;
 *     every other sky layer consumer (CapaSol, Planetas, ...) runs synchronously unchanged.
 *   - Sprites.capas / Sprites.m GETFIELD: for the deferred Sprites object of the current call,
 *     return the previous completed Snapshot (its layers + its modelview matrix) so the render
 *     thread only draws while the worker fills the next frame's layers.
 * The target is a package-private final class and Sprites is package-private, hence
 * targets = "..." and @Coerce Object for the field owner.
 */
@Mixin(targets = "com.crist.celestech.cliente.cielo.DibujoCielo", remap = false)
public abstract class CelestechDibujoCieloMixin {
    private static final String FBC_SPRITES =
            "sprites(Lorg/joml/Matrix4f;Lorg/joml/Matrix4f;Ljava/util/function/Consumer;)V";

    @Redirect(
            method = FBC_SPRITES,
            at = @At(value = "INVOKE", target = "Ljava/util/function/Consumer;accept(Ljava/lang/Object;)V"),
            remap = false)
    private static void fbc$accept(Consumer<Object> consumer, Object sprites) {
        CelestechSkyAsync.accept(consumer, sprites);
    }

    @Redirect(
            method = FBC_SPRITES,
            at = @At(value = "FIELD", target = "Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;capas:Ljava/util/List;"),
            remap = false)
    private static List<?> fbc$capas(@Coerce Object sprites) {
        return CelestechSkyAsync.capas(sprites);
    }

    @Redirect(
            method = FBC_SPRITES,
            at = @At(value = "FIELD", target = "Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;m:Lorg/joml/Matrix4f;"),
            remap = false)
    private static Matrix4f fbc$m(@Coerce Object sprites) {
        return CelestechSkyAsync.m(sprites);
    }
}
