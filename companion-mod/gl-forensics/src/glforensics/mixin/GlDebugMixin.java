package glforensics.mixin;

import com.mojang.blaze3d.platform.GlDebug;
import glforensics.GlForensicsRecorder;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Target verified with javap on client-1.21.1-20240808.144430-srg.jar:
 *   private static void printDebugLog(int, int, int, int, int, long, long)
 *   descriptor: (IIIIIJJ)V
 * This is the method that logs "OpenGL debug message: {}" (the line seen in latest.log).
 */
@Mixin(GlDebug.class)
public abstract class GlDebugMixin {
    @Inject(method = "printDebugLog(IIIIIJJ)V", at = @At("HEAD"))
    private static void glforensics$onPrintDebugLog(int source, int type, int id, int severity, int count,
                                                    long message, long userParam, CallbackInfo ci) {
        try {
            GlForensicsRecorder.onDebugMessage(source, type, id, severity, count, message, userParam);
        } catch (Throwable ignored) {
            // telemetry must never interfere with GlDebug's own logging
        }
    }
}
