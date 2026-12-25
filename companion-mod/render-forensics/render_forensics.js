// kubejs/client_scripts/render_forensics.js
//
// KubeJS 2101.7.2-build.381 (Minecraft 1.21.1 / NeoForge) client-side render telemetry.
// Companion to kubejs/server_scripts/forensics_logger.js ([FORENSICS]) and Stage 6 of
// mc-modpack-auditor (src/6_shader_auditor.ts).
//
// v3 (2026-12-25): v1 emitted only INIT in four launches (callback never fired); v2 added
// DIAG records (worked: run 5 produced DIAG + 26 FRAME + 286 STAGE records). v3 fixes the
// frame counter: with a shader pack active Iris renders the level twice per frame (shadow
// pass + main pass), so the RenderType-mapped stages (solid, cutout, cutout_mipped,
// translucent) fire twice per frame while after_sky/after_entities/.../after_level fire
// once. v2 treated any repeated stage name as a frame boundary and double-counted frames
// (fps x2) while shaders were on. v3 uses `after_level` (once per frame) as the boundary
// and attributes each inter-callback gap to the stage that preceded it: STAGE `ms` is the
// wall-clock time from that stage's callback to the next stage callback (the work that
// follows the dispatch, including the frame tail after `after_level`).
//
// APIs used (verified with javap against the installed jars):
//   kubejs-neoforge-2101.7.2-build.381.jar
//     dev.latvian.mods.kubejs.plugin.builtin.wrapper.NativeEventWrapper.onEvent(Class, Consumer)
//       -> NeoForge.EVENT_BUS.addListener(...) (bound as global `NativeEvents`); a String
//       class name is converted via KubeJSContext.classOf -> loadJavaClass.
//     dev.latvian.mods.kubejs.plugin.builtin.wrapper.UtilsWrapper.getSystemTime() -> System.currentTimeMillis()
//     dev.latvian.mods.kubejs.plugin.builtin.BuiltinKubeJSClientPlugin.registerBindings: Client -> Minecraft.getInstance()
//     dev.latvian.mods.kubejs.plugin.builtin.event.ClientEvents TICK (KubeJS event, posted from MinecraftClientMixin)
//     dev.latvian.mods.kubejs.script.ConsoleJS.info(Object) -> CLIENT logger -> logs/latest.log
//   neoforge-21.1.268-universal.jar
//     net.neoforged.neoforge.client.event.RenderLevelStageEvent; Stage.toString() = after_sky ... after_level
//     net.neoforged.neoforge.client.event.ClientTickEvent$Pre
//   iris-neoforge-1.8.14-beta.1+mc1.21.1.jar (optional)
//     net.irisshaders.iris.api.v0.IrisApi.getInstance().isShaderPackInUse()
//
// Records: [RENDER_FORENSICS] <json>, one per line
//   INIT  {event, script, version, window_ms, window_frames, stages, ts}
//   DIAG  {event:"DIAG", which, ..., ts}
//   FRAME {event:"FRAME", frames, span_ms, fps, ms, ms_max, fb, shader_pack_in_use, ts}
//   STAGE {event:"STAGE", stage, samples, ms, ms_max, fb, shader_pack_in_use, ts}
//
// Limits (not obtainable from a KubeJS client script):
//   GL_ERROR records — GlDebug/glDebugMessageCallback is not exposed to KubeJS; Stage 6
//   counts GL_INVALID_OPERATION lines from the log.
//   framebuffer depth FORMAT and entity_shadow_count — RenderLevelStageEvent carries stage,
//   matrices, camera and frustum only. `fb` is the main render-target size WxH.
//   `ms` in STAGE records is the wall-clock interval since that stage's own previous callback
//   (a frame period for once-per-frame stages; half that for the RenderType stages while a
//   shader pack's shadow pass is active). It is not the time spent inside the stage.

var RENDER_FORENSICS_PREFIX = '[RENDER_FORENSICS] ';
var WINDOW_FRAMES = 300;
var WINDOW_MS = 5000;
var STAGE_ORDER = [
    'after_sky', 'after_solid_blocks', 'after_cutout_mipped_blocks', 'after_cutout_blocks',
    'after_entities', 'after_block_entities', 'after_translucent_blocks', 'after_tripwire_blocks',
    'after_particles', 'after_weather', 'after_level'
];

var irisApi = null;
try {
    irisApi = Java.loadClass('net.irisshaders.iris.api.v0.IrisApi').getInstance();
} catch (err) {
    irisApi = null;
}

var stageStats = {};
var lastStage = null;
var lastCallbackTs = null;
var lastFrameEndTs = null;
var windowStartTs = null;
var framesInWindow = 0;
var frameSamples = 0;
var frameSum = 0;
var frameMax = 0;
var renderCallbacks = 0;
var renderErrors = 0;
var tickCallbacks = 0;
var nativeTickCallbacks = 0;

function round2(n) { return Math.round(n * 100) / 100; }
function round1(n) { return Math.round(n * 10) / 10; }
function nowMs() { try { return Number(Utils.getSystemTime()); } catch (err) { return Date.now(); } }

function framebufferSize() {
    try {
        var rt = Client.getMainRenderTarget();
        if (rt === null || rt === undefined) return null;
        return String(rt.width) + 'x' + String(rt.height);
    } catch (err) {
        return null;
    }
}

function shaderPackInUse() {
    if (irisApi === null) return null;
    try { return Boolean(irisApi.isShaderPackInUse()); } catch (err) { return null; }
}

function emit(record) {
    console.info(RENDER_FORENSICS_PREFIX + JSON.stringify(record));
}

function own(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

function statsFor(stage) {
    if (!own(stageStats, stage)) {
        stageStats[stage] = { samples: 0, sum: 0, max: 0 };
    }
    return stageStats[stage];
}

function isFrameEnd(stage) {
    return stage === 'after_level' || stage === 'minecraft:after_level';
}

function flushWindow(now) {
    var fb = framebufferSize();
    var shaders = shaderPackInUse();
    var span = windowStartTs === null ? 0 : now - windowStartTs;
    if (framesInWindow > 0 && span > 0) {
        emit({
            event: 'FRAME',
            frames: framesInWindow,
            span_ms: round2(span),
            fps: round1(framesInWindow * 1000 / span),
            ms: frameSamples > 0 ? round2(frameSum / frameSamples) : null,
            ms_max: frameSamples > 0 ? round2(frameMax) : null,
            fb: fb,
            shader_pack_in_use: shaders,
            ts: now
        });
    }
    var keys = Object.keys(stageStats).sort();
    for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var s = stageStats[k];
        if (s.samples === 0) continue;
        emit({
            event: 'STAGE',
            stage: k,
            samples: s.samples,
            ms: round2(s.sum / s.samples),
            ms_max: round2(s.max),
            fb: fb,
            shader_pack_in_use: shaders,
            ts: now
        });
    }
    windowStartTs = now;
    framesInWindow = 0;
    frameSamples = 0;
    frameSum = 0;
    frameMax = 0;
    stageStats = {};
}

function onStage(event) {
    renderCallbacks += 1;
    try {
        var now = nowMs();
        var stage = 'unknown';
        var stageOk = true;
        try { stage = String(event.getStage().toString()); } catch (e1) { stage = 'unknown'; stageOk = false; }
        if (renderCallbacks === 1) {
            emit({ event: 'DIAG', which: 'render_first_callback', stage: stage, stage_ok: stageOk, ts: now });
        }

        // Attribute the time since the previous callback to the stage that preceded it.
        if (lastCallbackTs !== null && lastStage !== null) {
            var delta = now - lastCallbackTs;
            if (delta >= 0) {
                var s = statsFor(lastStage);
                s.samples += 1;
                s.sum += delta;
                if (delta > s.max) s.max = delta;
            }
        }
        lastCallbackTs = now;
        lastStage = stage;

        if (windowStartTs === null) windowStartTs = now;

        if (isFrameEnd(stage)) {
            if (lastFrameEndTs !== null) {
                var fm = now - lastFrameEndTs;
                if (fm >= 0) {
                    frameSamples += 1;
                    frameSum += fm;
                    if (fm > frameMax) frameMax = fm;
                }
            }
            lastFrameEndTs = now;
            framesInWindow += 1;
            if (framesInWindow >= WINDOW_FRAMES || now - windowStartTs >= WINDOW_MS) {
                flushWindow(now);
            }
        }
    } catch (err) {
        renderErrors += 1;
        if (renderErrors <= 3) {
            try { emit({ event: 'DIAG', which: 'render_error', error: String(err), ts: nowMs() }); } catch (e2) { /* console itself failed */ }
        }
    }
}

emit({
    event: 'DIAG',
    which: 'load',
    version: 3,
    has_native_events: typeof NativeEvents,
    has_client_events: typeof ClientEvents,
    has_utils: typeof Utils,
    has_client: typeof Client,
    has_iris_api: irisApi !== null,
    ts: nowMs()
});

try {
    NativeEvents.onEvent('net.neoforged.neoforge.client.event.RenderLevelStageEvent', onStage);
    emit({ event: 'DIAG', which: 'registered_render_stage_listener', ts: nowMs() });
} catch (err) {
    emit({ event: 'DIAG', which: 'register_render_stage_error', error: String(err), ts: nowMs() });
}

try {
    NativeEvents.onEvent('net.neoforged.neoforge.client.event.ClientTickEvent$Pre', function (event) {
        nativeTickCallbacks += 1;
        if (nativeTickCallbacks === 1) emit({ event: 'DIAG', which: 'native_client_tick_first', ts: nowMs() });
    });
} catch (err) {
    emit({ event: 'DIAG', which: 'register_native_tick_error', error: String(err), ts: nowMs() });
}

try {
    ClientEvents.tick(function (event) {
        tickCallbacks += 1;
        if (tickCallbacks === 1) emit({ event: 'DIAG', which: 'kjs_client_tick_first', ts: nowMs() });
    });
} catch (err) {
    emit({ event: 'DIAG', which: 'register_kjs_tick_error', error: String(err), ts: nowMs() });
}

emit({
    event: 'INIT',
    script: 'render_forensics',
    version: 3,
    window_frames: WINDOW_FRAMES,
    window_ms: WINDOW_MS,
    stages: STAGE_ORDER.slice(),
    ts: nowMs()
});
