# gl-forensics (companion mod, 1.0.0)

Read-only NeoForge 1.21.1 client mixin mod. It observes OpenGL debug errors and render-target
mutation history; it changes no GL state, no files, and no configuration.

## What it records

`[GL_FORENSICS]` JSON lines in `logs/latest.log` (SLF4J logger name `GL Forensics`):

- `GL_ERROR_TRACE` — emitted once per unique `(id, message)` pair. Every error message still costs a
  map lookup (and `GLDebugMessageCallback.getMessage` to build the key); the stack walk, mod-id lookup and
  JSON line happen only on the first occurrence:
  - `id`, `severity`, `source`, `type`, `message` from `GlDebug.printDebugLog` (target verified: `(IIIIIJJ)V`)
  - `caller_mod`, `caller_class`, `caller_method`, `caller_line`, `caller_frame` — first stack frame outside
    the JDK / LWJGL / `com.mojang.blaze3d` / Mixin / FML / gl-forensics, with the JAR's file name mapped to a
    NeoForge modId via `ModList.get().getModFiles()`
  - `stack` — up to 20 filtered frames
  - `recent_fbo_mutations` — last 8 entries of a 16-entry thread-local ring buffer of
    `enable_stencil` (`RenderTarget.enableStencil` HEAD, only when it actually flips), `create_buffers`
    (`RenderTarget.createBuffers` RETURN) and `copy_depth_from` (`RenderTarget.copyDepthFrom` HEAD) with
    `fbo_id`, `width`, `height`, `stencil_enabled`, `depth_format` (36013 = `GL_DEPTH32F_STENCIL8` when
    stencil is enabled, else 6402 = `GL_DEPTH_COMPONENT`), source FBO fields for `copy_depth_from`, and
    the caller mod/frame. For `copy_depth_from` the stack walk (caller mod/frame) is done only when the
    source and destination disagree on stencil; a matching per-frame copy is recorded with `caller_mod=null`.

## Limits

- `GlDebug` messages on NVIDIA may be delivered asynchronously (KHR_debug non-synchronous mode), so
  `caller_*` is the first mod frame on the render thread at callback time and may sit a call or two after
  the failing GL call. `recent_fbo_mutations` still names the mutator and the mismatched FBO formats.
- The first stack capture happens once per unique `(id, message)`; later occurrences are counted but not
  re-logged.
- Mixin configs are declared via `[[mixins]] config="glforensics.mixins.json"` in `neoforge.mods.toml`
  (same mechanism as the installed diegesis / kubejs jars).

## Build

```bash
./build.sh            # javac --release 21 + jar, no Gradle; output build/gl-forensics-1.0.0.jar
```
`MC_LIBRARIES` overrides `/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries`.

## Install (manual, reversible)

Copy `build/gl-forensics-1.0.0.jar` into the instance `mods/` directory, launch the game, and look for
`[GL_FORENSICS]` lines in `logs/latest.log`. Remove the jar to revert. This mod is read-only; it is not
needed for the fix layer.
