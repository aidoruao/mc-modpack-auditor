# render-forensics (KubeJS client script)

`render_forensics.js` is the client-side telemetry script that feeds Stage 6
(`src/6_shader_auditor.ts`) and the fix layer's `RENDER_FORENSICS` parser. It is a KubeJS
client script — copy it to `<instance>/kubejs/client_scripts/render_forensics.js` (the
auditor itself never writes to the instance).

- Installed copy at 2026-12-25: **9,576 bytes**, sha256
  `5d1f1a153a57d04ace3fe81ab76dfda224501750369a29eb0daa55a93a1635ae`. Its records carry
  `"version": 3` (the handoff calls this file v3.1; the payload exposes version 3).
- Writes one `[RENDER_FORENSICS] <json>` line to the client log per record:
  - `INIT` — script, version, window_ms, window_frames, stages, ts
  - `DIAG` — which, ..., ts
  - `FRAME` — frames, span_ms, fps, ms, ms_max, fb, shader_pack_in_use, ts
  - `STAGE` — stage, samples, ms, ms_max, fb, shader_pack_in_use, ts
- v2 counted a "frame" on every repeated stage name; with a shaderpack active Iris runs the
  RenderType stages twice per frame (shadow pass + main pass), so v2 shader-on FRAME records
  had frames/fps doubled and ms halved. v3 uses `after_level` (once per frame) as the frame
  boundary in `onStage()`/`isFrameEnd()` and attributes each inter-callback gap to the stage
  that preceded it: `STAGE ms` is the wall-clock time from that stage's callback to the next
  stage callback.
- Documentation bug in the script itself: its "Limits" comment still says `STAGE ms` is the
  interval since that stage's own previous callback (v2 semantics). The code (`onStage`) and
  the header comment describe the v3 contract; `src/6_shader_auditor.ts` / `shader-budget-tuning.ts`
  use the v3 reading.
- Limits: GL errors are not obtainable from KubeJS (`GlDebug`/`glDebugMessageCallback` is not
  exposed to KubeJS) — the companion Mixin mod `companion-mod/gl-forensics/` records those.

The script is byte-identical to the installed instance copy; `sha256sum` verifies it.
