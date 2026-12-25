# depth-blit-stencil-compat (1.0.0)

Reversible Mixin fix for NeoForge 1.21.1 `RenderTarget.copyDepthFrom`: when the source render target is
stencil-enabled (`GL_DEPTH32F_STENCIL8`, format 36013) and the destination is not (`GL_DEPTH_COMPONENT`,
format 6402), the destination's `enableStencil()` is called once at `copyDepthFrom` HEAD, so the depth
blit runs between matching formats. This targets the `GL_INVALID_OPERATION` id=1282
"Depth formats do not match" error produced when anthology enables stencil on the main target and kubejs
(`HighlightRenderer$ShaderChain#clearDepth`) copies its depth into a non-stencil `PostChain` temp target
every frame — without disabling either mod.

## Limitation

The upgrade is one-directional and sticky: a destination upgraded here keeps the stencil flag. If such
a target later copies depth from a *non-stencil* source, the inverse format mismatch would raise the
same id=1282 (vanilla has the same issue with a stencil-enabled main target copying from a plain one).
The shim does not downgrade targets and does not handle the inverse direction; it is scoped to the
stencil-source → plain-destination case (anthology main target → kubejs `mcDepthInput`).

## Files

- `src/depthstencilcompat/DepthStencilCompatMod.java` — `@Mod("depthstencilcompat")`
- `src/depthstencilcompat/mixin/RenderTargetCopyDepthCompatMixin.java` — `@Inject` at
  `copyDepthFrom(Lcom/mojang/blaze3d/pipeline/RenderTarget;)V` HEAD
- `src/depthstencilcompat.mixins.json` — mixin config referenced from `META-INF/neoforge.mods.toml`
  via `[[mixins]] config=...` (same mechanism as the installed diegesis/kubejs jars)
- `build.sh` — `javac --release 21` + `jar --date=...`; prints the jar SHA-256 (reproducible)
- `build/depth-stencil-compat-1.0.0.jar` — built artifact, SHA-256 pinned in `../../registry.json`

## Install / revert

Do not copy by hand: use `node fixes-and-resolutions/apply_resolutions.ts --audit-report <report> --apply`
(backs up, verifies, records SHA-256 in state.json) and `--revert` to remove it. Manual alternative: copy
the jar into `mods/` and delete it to revert.

## Verification

- `javap -v` on the jar shows the `@Mixin(RenderTarget)` annotation, `@Shadow` members and the `@Inject`
  descriptor `copyDepthFrom(Lcom/mojang/blaze3d/pipeline/RenderTarget;)V`.
- Two builds give the same SHA-256 (`e0958c28…af983`).
- **Not yet run in-game** (see `../../MANIFEST.md` gaps): runtime behaviour and the one-time
  `enableStencil()` buffer reallocation are unverified live. After launching, look for
  `depth-stencil-compat: dest fbo=` in `logs/latest.log` and check that
  `GL_INVALID_OPERATION … Depth formats do not match` stops appearing.
