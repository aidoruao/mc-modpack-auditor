package depthstencilcompat.mixin;

import com.mojang.blaze3d.pipeline.RenderTarget;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Depth-stencil format compatibility shim, injected at HEAD of
 * RenderTarget.copyDepthFrom(RenderTarget) (descriptor verified with javap on
 * neoforge-21.1.268-client.jar: (Lcom/mojang/blaze3d/pipeline/RenderTarget;)V).
 *
 * NeoForge 1.21.1 RenderTarget.createBuffers allocates GL_DEPTH_COMPONENT (6402) while
 * stencilEnabled is false and GL_DEPTH32F_STENCIL8 (36013) once enableStencil() has run.
 * glBlitFramebuffer requires matching depth formats, so a depth blit from a stencil-enabled
 * source into a non-stencil destination raises GL_INVALID_OPERATION "Depth formats do not
 * match" (id=1282). When that exact mismatch is about to happen, upgrade the destination
 * via the same public RenderTarget.enableStencil() the mods already use, once per target.
 *
 * Limitation: the upgrade is one-directional and sticky. If a destination upgraded here later
 * copies depth from a non-stencil source, the mismatch reappears in the opposite direction
 * (that is the same situation vanilla has when a stencil-enabled target copies from a plain
 * one). This shim deliberately does not downgrade targets; it is scoped to the
 * stencil-source -> plain-destination case observed with anthology + kubejs.
 */
@Mixin(RenderTarget.class)
public abstract class RenderTargetCopyDepthCompatMixin {
    private static final Logger LOGGER = LoggerFactory.getLogger("depth-stencil-compat");

    @Shadow
    public int width;

    @Shadow
    public int height;

    @Shadow
    public int viewWidth;

    @Shadow
    public int viewHeight;

    @Shadow
    public int frameBufferId;

    @Shadow
    public abstract boolean isStencilEnabled();

    @Shadow
    public abstract void enableStencil();

    @Inject(method = "copyDepthFrom(Lcom/mojang/blaze3d/pipeline/RenderTarget;)V", at = @At("HEAD"))
    private void dsc$matchStencilFormat(RenderTarget other, CallbackInfo ci) {
        try {
            if (other == null || !other.isStencilEnabled() || this.isStencilEnabled()) {
                return;
            }
            if (this.viewWidth <= 0 || this.viewHeight <= 0) {
                return;
            }
            LOGGER.info(
                    "depth-stencil-compat: dest fbo={} {}x{} stencil=false copies depth from stencil source fbo={} {}x{}; enabling stencil on dest before blit",
                    this.frameBufferId, this.width, this.height, other.frameBufferId, other.width, other.height);
            this.enableStencil();
        } catch (Throwable t) {
            LOGGER.warn("depth-stencil-compat: could not synchronize depth format: {}", t.toString());
        }
    }
}
