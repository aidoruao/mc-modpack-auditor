package glforensics.mixin;

import com.mojang.blaze3d.pipeline.RenderTarget;
import glforensics.GlForensicsRecorder;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Targets verified with javap on neoforge-21.1.268-client.jar (the patched RenderTarget
 * loaded at runtime) and client-1.21.1-20240808.144430-srg.jar:
 *   public void enableStencil()            ()V
 *   public boolean isStencilEnabled()      ()Z
 *   public void createBuffers(int,int,boolean) (IIZ)V
 *   public void copyDepthFrom(RenderTarget) (Lcom/mojang/blaze3d/pipeline/RenderTarget;)V
 * Read-only: records into a thread-local ring buffer; changes no state.
 */
@Mixin(RenderTarget.class)
public abstract class RenderTargetStencilMixin {
    @Shadow
    public int width;

    @Shadow
    public int height;

    @Shadow
    public int frameBufferId;

    @Shadow
    public abstract boolean isStencilEnabled();

    @Inject(method = "enableStencil()V", at = @At("HEAD"))
    private void glforensics$onEnableStencil(CallbackInfo ci) {
        try {
            if (!this.isStencilEnabled()) {
                GlForensicsRecorder.recordEnableStencil(this.frameBufferId, this.width, this.height);
            }
        } catch (Throwable ignored) {
        }
    }

    @Inject(method = "createBuffers(IIZ)V", at = @At("RETURN"))
    private void glforensics$onCreateBuffers(int width, int height, boolean clearError, CallbackInfo ci) {
        try {
            GlForensicsRecorder.recordCreateBuffers(this.frameBufferId, this.width, this.height, this.isStencilEnabled());
        } catch (Throwable ignored) {
        }
    }

    @Inject(method = "copyDepthFrom(Lcom/mojang/blaze3d/pipeline/RenderTarget;)V", at = @At("HEAD"))
    private void glforensics$onCopyDepthFrom(RenderTarget other, CallbackInfo ci) {
        try {
            if (other == null) {
                return;
            }
            GlForensicsRecorder.recordCopyDepthFrom(this.frameBufferId, this.width, this.height, this.isStencilEnabled(),
                    other.frameBufferId, other.width, other.height, other.isStencilEnabled());
        } catch (Throwable ignored) {
        }
    }
}
