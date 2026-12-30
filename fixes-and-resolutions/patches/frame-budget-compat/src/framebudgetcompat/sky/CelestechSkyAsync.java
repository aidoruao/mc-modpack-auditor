package framebudgetcompat.sky;

import com.crist.celestech.cliente.comun.CompatShaders;
import framebudgetcompat.section.FbcWorkerPool;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import net.minecraft.client.DeltaTracker;
import net.minecraft.client.Minecraft;
import org.joml.Matrix4f;

/**
 * v2.0.0 Target A: off-thread star-dome vertex generation for celestech CampoEstelar#dibujar.
 *
 * Spark profile 2026-12-30 14:38:08 (12A_BENCH, night): CampoEstelar#dibujar 2.297 ms/frame,
 * of which the pure-CPU Consumer.accept generation (brumaNocturna + viaLactea + estrellas ->
 * pintar -> pintarEstrella -> DibujoCielo$Sprites.poner/anadir, incl. StrictMath#acos 0.597
 * and HashMap hash 0.563) is ~1.66 ms/frame; the GL vertex build + draw is ~0.75 ms/frame.
 *
 * Mechanism (double buffer, 1-frame latency):
 *   - DibujoCielo.sprites(Matrix4f, Matrix4f, Consumer) creates a fresh Sprites object (with a
 *     copy of the event modelview matrix) and calls Consumer.accept(sprites).
 *   - CelestechDibujoCieloMixin redirects that accept call: for CampoEstelar$lambda consumers the
 *     consumer is submitted to FbcWorkerPool and runs consumer.accept(sprites) on a daemon
 *     worker; when it completes the worker publishes a Snapshot(capas, m) in a volatile slot.
 *   - The same DibujoCielo.sprites invocation reads Sprites.capas / Sprites.m through redirects
 *     that return the PREVIOUS completed snapshot for the deferred Sprites object, so the render
 *     thread only iterates the previous snapshot's layers and issues the draw (dibujar/quad/
 *     vertex -> BufferBuilder -> GL) while the worker prepares the next frame.
 *   - First frame of a consumer (no snapshot yet) runs synchronously (no missing frame).
 *   - The only values the worker would read from render-thread state are pre-captured on the
 *     render thread before submit: CompatShaders.packActivo() (boolean) and
 *     ClientLevel#getRainLevel(partialTick) (float, via Minecraft.getTimer()); two @Redirects in
 *     CampoEstelar (pintarEstrella/viaLactea packActivo, lambda$dibujar$1 getRainLevel) read
 *     those captured volatiles, so the worker never dereferences a live Level.
 *
 * Fail-open: non-CampoEstelar consumers run synchronously; any Throwable runs the consumer on the
 * calling thread; a dropped worker task keeps the previous snapshot (self-heals next frame).
 */
public final class CelestechSkyAsync {
    private static final String CAMPO_LAMBDA_PREFIX = "com.crist.celestech.cliente.cielo.CampoEstelar$$Lambda";
    private static final Map<Class<?>, Slot> SLOTS = new ConcurrentHashMap<>();

    private static volatile Object deferredSprites;
    private static volatile Snapshot deferredDraw;
    private static volatile boolean packActivo;
    private static volatile float rainLevel;

    private static final class Snapshot {
        final List<?> capas;
        final Matrix4f m;

        Snapshot(List<?> capas, Matrix4f m) {
            this.capas = capas;
            this.m = m;
        }
    }

    private static final class Slot {
        volatile Snapshot snapshot;
    }

    private CelestechSkyAsync() {
    }

    public static boolean packActivo() {
        return packActivo;
    }

    public static float rainLevel() {
        return rainLevel;
    }

    /** Redirect handler for Consumer.accept(Object) inside DibujoCielo.sprites(...). */
    public static void accept(Consumer<Object> consumer, Object sprites) {
        if (consumer == null) {
            return;
        }
        if (sprites == null || !consumer.getClass().getName().startsWith(CAMPO_LAMBDA_PREFIX)) {
            consumer.accept(sprites);
            return;
        }
        try {
            Slot slot = SLOTS.computeIfAbsent(consumer.getClass(), k -> new Slot());
            packActivo = CompatShaders.packActivo();
            rainLevel = readRainLevel();
            Snapshot previous = slot.snapshot;
            if (previous == null) {
                consumer.accept(sprites);
                slot.snapshot = capture(sprites);
                deferredSprites = null;
                deferredDraw = null;
                return;
            }
            deferredSprites = sprites;
            deferredDraw = previous;
            FbcWorkerPool.submit(() -> {
                try {
                    consumer.accept(sprites);
                    slot.snapshot = capture(sprites);
                } catch (Throwable ignored) {
                    // fail-open: keep the previous snapshot
                }
            });
        } catch (Throwable t) {
            deferredSprites = null;
            deferredDraw = null;
            try {
                consumer.accept(sprites);
            } catch (Throwable ignored) {
                // fail-open
            }
        }
    }

    /** Redirect handler for Sprites.capas GETFIELD inside DibujoCielo.sprites(...). */
    public static List<?> capas(Object sprites) {
        try {
            if (sprites == deferredSprites) {
                Snapshot snapshot = deferredDraw;
                if (snapshot != null && snapshot.capas != null) {
                    return snapshot.capas;
                }
                return Collections.emptyList();
            }
            if (sprites instanceof SpritesAccess access) {
                List<?> real = access.fbc$capas();
                return real != null ? real : Collections.emptyList();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
        return Collections.emptyList();
    }

    /** Redirect handler for Sprites.m GETFIELD inside DibujoCielo.sprites(...). */
    public static Matrix4f m(Object sprites) {
        try {
            if (sprites == deferredSprites) {
                Snapshot snapshot = deferredDraw;
                if (snapshot != null && snapshot.m != null) {
                    return snapshot.m;
                }
            }
            if (sprites instanceof SpritesAccess access) {
                return access.fbc$m();
            }
        } catch (Throwable ignored) {
            // fail-open
        }
        return new Matrix4f();
    }

    private static Snapshot capture(Object sprites) {
        SpritesAccess access = (SpritesAccess) sprites;
        return new Snapshot(access.fbc$capas(), access.fbc$m());
    }

    private static float readRainLevel() {
        try {
            Minecraft mc = Minecraft.getInstance();
            if (mc == null) {
                return 0.0f;
            }
            DeltaTracker timer = mc.getTimer();
            float partialTick = timer == null ? 0.0f : timer.getGameTimeDeltaPartialTick(true);
            return mc.level == null ? 0.0f : mc.level.getRainLevel(partialTick);
        } catch (Throwable t) {
            return 0.0f;
        }
    }
}
