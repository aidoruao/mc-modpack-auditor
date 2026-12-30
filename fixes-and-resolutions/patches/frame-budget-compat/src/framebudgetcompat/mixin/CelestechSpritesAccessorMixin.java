package framebudgetcompat.mixin;

import framebudgetcompat.sky.SpritesAccess;
import java.util.List;
import org.joml.Matrix4f;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

/**
 * v2.0.0: read-only accessors for celestech DibujoCielo$Sprites (package-private final class).
 * javap: private final java.util.List capas; private final org.joml.Matrix4f m;
 */
@Mixin(targets = "com.crist.celestech.cliente.cielo.DibujoCielo$Sprites", remap = false)
public abstract class CelestechSpritesAccessorMixin implements SpritesAccess {
    @Accessor(value = "capas", remap = false)
    @Override
    public abstract List<?> fbc$capas();

    @Accessor(value = "m", remap = false)
    @Override
    public abstract Matrix4f fbc$m();
}
