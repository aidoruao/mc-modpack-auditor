package framebudgetcompat.mixin;

import net.minecraft.client.gui.screens.Screen;
import org.tastytrash.spatialGUI.render.ScreenTexture;
import org.tastytrash.spatialGUI.util.RenderUtil;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Spatial GUI: while a screen is open the mod re-renders the whole 2D Screen into its offscreen
 * target every frame (ScreenExtractor.extractIsolatedScreen). Spark 12:28:58: 3,080 ms in the
 * 60 s window a screen was open. The earlier time gate (skip if &lt; 33 ms since last extract) did
 * not fire because one extraction itself takes &gt; 33 ms, so every call looked "due".
 *
 * Fix (v1.5.0): call-count gate. For the same Screen object, extract on every other call (call 1,
 * 3, 5, ...), with a 100 ms safety so very slow frames still refresh. A new Screen always
 * extracts immediately. The world keeps drawing the cached ScreenTexture quad on skipped frames.
 * Fail-open on any error.
 */
@Mixin(targets = "org.tastytrash.spatialGUI.render.ScreenExtractor", remap = false)
public abstract class SpatialGuiExtractThrottleMixin {
    private static Object fbc$lastScreen;
    private static long fbc$lastNanos;
    private static int fbc$calls;

    @Inject(method = "extractIsolatedScreen(Lnet/minecraft/client/gui/screens/Screen;FLorg/tastytrash/spatialGUI/util/RenderUtil$QuadBasis;Lorg/tastytrash/spatialGUI/util/RenderUtil$CylinderBasis;Lorg/tastytrash/spatialGUI/render/ScreenTexture;)V", at = @At("HEAD"), cancellable = true, remap = false)
    private void fbc$throttleExtract(Screen screen, float partialTick, RenderUtil.QuadBasis quad, RenderUtil.CylinderBasis cyl, ScreenTexture texture, CallbackInfo ci) {
        try {
            long now = System.nanoTime();
            if (screen != fbc$lastScreen) {
                fbc$lastScreen = screen;
                fbc$lastNanos = now;
                fbc$calls = 1;
                return;
            }
            fbc$calls++;
            boolean alternate = (fbc$calls & 1) == 0;
            boolean dueByTime = (now - fbc$lastNanos) > 100_000_000L;
            if (alternate && !dueByTime) {
                ci.cancel();
                return;
            }
            fbc$lastNanos = now;
        } catch (Throwable ignored) {
            // fail open: let the original extraction run
        }
    }
}
