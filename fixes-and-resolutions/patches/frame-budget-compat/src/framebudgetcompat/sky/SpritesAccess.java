package framebudgetcompat.sky;

import java.util.List;
import org.joml.Matrix4f;

/**
 * Implemented on com.crist.celestech.cliente.cielo.DibujoCielo$Sprites by
 * CelestechSpritesAccessorMixin: read-only accessors to the per-frame sprite layer list and
 * the modelview matrix copy the Sprites object was constructed with (javap:
 * DibujoCielo$Sprites fields `capas` java.util.List and `m` org.joml.Matrix4f).
 */
public interface SpritesAccess {
    List<?> fbc$capas();

    Matrix4f fbc$m();
}
