package framebudgetcompat.mixin;

import com.hyrrx.hardcoretruedarkness.client.ShaderCompatibilityGuard;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Hardcore True Darkness ShaderPackState: every client tick calls tick() -> getRenderingPath(report),
 * which re-resolves the config file (findConfigFile -> File.isFile) and stats it
 * (isFile/lastModified/length) before consulting its own probe cache. Spark 03:28:02: 536 ms
 * per 60 s (0.46 ms/frame), 404 ms of it WinNTFileSystem#getBooleanAttributes0.
 *
 * Memo the resolved RenderingPath for up to 1000 ms for the same DetectionReport summary; the
 * mod's own invalidate() clears the memo. Fail-open (any error runs the original).
 */
@Mixin(targets = "com.hyrrx.hardcoretruedarkness.client.ShaderPackState", remap = false)
public abstract class ShaderPackStateMemoMixin {
    private static String fbc$lastSummary;
    private static Object fbc$lastPath;
    private static long fbc$lastNanos;
    private static final long FBC_TTL_NANOS = 1_000_000_000L;
    private static final String FBC_GET = "getRenderingPath(Lcom/hyrrx/hardcoretruedarkness/client/ShaderCompatibilityGuard$DetectionReport;)Lcom/hyrrx/hardcoretruedarkness/client/ShaderPackState$RenderingPath;";

    @Inject(method = FBC_GET, at = @At("HEAD"), cancellable = true, remap = false)
    private static void fbc$memoHead(ShaderCompatibilityGuard.DetectionReport report, CallbackInfoReturnable<Object> cir) {
        try {
            if (report == null || fbc$lastPath == null) {
                return;
            }
            String summary = report.summary();
            if (summary != null && summary.equals(fbc$lastSummary) && (System.nanoTime() - fbc$lastNanos) < FBC_TTL_NANOS) {
                cir.setReturnValue(fbc$lastPath);
            }
        } catch (Throwable ignored) {
            // fail open: fall through to the original method
        }
    }

    @Inject(method = FBC_GET, at = @At("RETURN"), remap = false)
    private static void fbc$memoReturn(ShaderCompatibilityGuard.DetectionReport report, CallbackInfoReturnable<Object> cir) {
        try {
            if (report == null) {
                return;
            }
            Object value = cir.getReturnValue();
            if (value != null) {
                fbc$lastPath = value;
                fbc$lastSummary = report.summary();
                fbc$lastNanos = System.nanoTime();
            }
        } catch (Throwable ignored) {
            // fail open
        }
    }

    @Inject(method = "invalidate()V", at = @At("TAIL"), remap = false)
    private static void fbc$memoInvalidate(CallbackInfo ci) {
        try {
            fbc$lastPath = null;
            fbc$lastSummary = null;
            fbc$lastNanos = 0L;
        } catch (Throwable ignored) {
            // fail open
        }
    }
}
