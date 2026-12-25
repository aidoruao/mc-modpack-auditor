package glforensics;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.CodeSource;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import net.neoforged.fml.ModList;
import net.neoforged.neoforgespi.language.IModFileInfo;
import net.neoforged.neoforgespi.language.IModInfo;
import net.neoforged.neoforgespi.locating.IModFile;
import org.lwjgl.opengl.GLDebugMessageCallback;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Read-only observer. Captures the first occurrence of each (id, message) OpenGL debug
 * error together with the render-thread stack and the last FBO mutations, and writes one
 * [GL_FORENSICS] JSON line per unique error to the game log.
 *
 * Nothing in this class mutates OpenGL state, files, or configuration.
 */
public final class GlForensicsRecorder {
    private static final Logger LOGGER = LoggerFactory.getLogger("GL Forensics");

    /** GL_DEBUG_TYPE_ERROR / GL_DEBUG_SEVERITY_HIGH (KHR_debug). */
    private static final int GL_DEBUG_TYPE_ERROR = 0x824C;
    private static final int GL_DEBUG_SEVERITY_HIGH = 0x9146;

    /** Apache-2.0 Chromium ANGLE-style constants used by the NeoForge 1.21.1 RenderTarget. */
    private static final int GL_DEPTH_COMPONENT = 6402;
    private static final int GL_DEPTH32F_STENCIL8 = 36013;

    private static final int RING_CAPACITY = 16;
    private static final int RECENT_LIMIT = 8;
    private static final int STACK_LIMIT = 20;

    private static final AtomicLong SEQ = new AtomicLong();
    private static final Map<String, AtomicInteger> SEEN = new ConcurrentHashMap<>();
    private static final ThreadLocal<ArrayDeque<FboMutation>> RING =
            ThreadLocal.withInitial(() -> new ArrayDeque<>(RING_CAPACITY));

    private static volatile Map<String, String> jarToMod;

    private static final String[] SKIP_PREFIXES = {
            "java.", "javax.", "jdk.", "sun.", "com.sun.",
            "org.lwjgl.", "com.mojang.blaze3d.",
            "org.spongepowered.", "glforensics.",
            "org.slf4j.", "org.apache.logging.log4j.",
            "net.neoforged.fml.", "net.neoforged.bus.", "net.neoforged.neoforgespi.",
            "net.neoforged.fancymodloader.", "org.jetbrains.", "kotlin."
    };

    private GlForensicsRecorder() {
    }

    public record Caller(String mod, String className, String methodName, int lineNumber) {
    }

    public record FboMutation(long seq, String event, int fboId, int width, int height,
                              boolean stencilEnabled, int depthFormat,
                              Integer sourceFboId, Boolean sourceStencilEnabled, Integer sourceDepthFormat,
                              String callerMod, String callerClass, String callerMethod, int callerLine) {
    }

    // ------------------------------------------------------------------
    // Called by GlDebugMixin at HEAD of GlDebug.printDebugLog(IIIIIJJ)V
    // ------------------------------------------------------------------

    public static void onDebugMessage(int source, int type, int id, int severity, int length, long message, long userParam) {
        try {
            if (type != GL_DEBUG_TYPE_ERROR && severity != GL_DEBUG_SEVERITY_HIGH) {
                return;
            }
            String text;
            try {
                text = GLDebugMessageCallback.getMessage(length, message);
            } catch (Throwable t) {
                text = "<unreadable>";
            }
            if (text == null) {
                text = "<null>";
            }
            String key = id + "|" + text;
            AtomicInteger counter = SEEN.computeIfAbsent(key, k -> new AtomicInteger());
            if (counter.getAndIncrement() != 0) {
                return;
            }
            emitTrace(source, type, id, severity, text);
        } catch (Throwable t) {
            try {
                LOGGER.warn("gl-forensics: could not record debug message: {}", t.toString());
            } catch (Throwable ignored) {
                // never let telemetry break rendering
            }
        }
    }

    private static void emitTrace(int source, int type, int id, int severity, String text) {
        List<StackWalker.StackFrame> frames = captureFrames();
        Caller caller = findCaller(frames);
        List<FboMutation> recent = recentMutations();

        StringBuilder sb = new StringBuilder(1024);
        sb.append("{\"event\":\"GL_ERROR_TRACE\"");
        sb.append(",\"id\":").append(id);
        sb.append(",\"severity\":").append(severity);
        sb.append(",\"source\":").append(source);
        sb.append(",\"type\":").append(type);
        sb.append(",\"message\":");
        jsonString(sb, text);
        sb.append(",\"caller_mod\":");
        jsonString(sb, caller == null ? null : caller.mod());
        sb.append(",\"caller_class\":");
        jsonString(sb, caller == null ? null : caller.className());
        sb.append(",\"caller_method\":");
        jsonString(sb, caller == null ? null : caller.methodName());
        sb.append(",\"caller_line\":").append(caller == null ? "null" : Integer.toString(caller.lineNumber()));
        sb.append(",\"caller_frame\":");
        jsonString(sb, caller == null ? null
                : caller.className() + "#" + caller.methodName() + "(" + caller.lineNumber() + ")");
        sb.append(",\"stack\":[");
        boolean first = true;
        int n = 0;
        for (StackWalker.StackFrame f : frames) {
            String cn = f.getClassName();
            if (isSkipped(cn)) {
                continue;
            }
            if (n >= STACK_LIMIT) {
                break;
            }
            if (!first) {
                sb.append(',');
            }
            first = false;
            jsonString(sb, cn + "#" + f.getMethodName() + "(" + f.getLineNumber() + ")");
            n++;
        }
        sb.append("],\"recent_fbo_mutations\":[");
        for (int i = 0; i < recent.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            appendMutation(sb, recent.get(i));
        }
        sb.append("]}");
        LOGGER.info("[GL_FORENSICS] {}", sb);
    }

    // ------------------------------------------------------------------
    // Called by RenderTargetStencilMixin
    // ------------------------------------------------------------------

    public static void recordEnableStencil(int fboId, int width, int height) {
        try {
            Caller c = findCaller(captureFrames());
            push(new FboMutation(SEQ.incrementAndGet(), "enable_stencil", fboId, width, height,
                    true, GL_DEPTH32F_STENCIL8, null, null, null,
                    c == null ? null : c.mod(), c == null ? null : c.className(),
                    c == null ? null : c.methodName(), c == null ? -1 : c.lineNumber()));
        } catch (Throwable ignored) {
        }
    }

    public static void recordCreateBuffers(int fboId, int width, int height, boolean stencilEnabled) {
        try {
            Caller c = findCaller(captureFrames());
            push(new FboMutation(SEQ.incrementAndGet(), "create_buffers", fboId, width, height,
                    stencilEnabled, stencilEnabled ? GL_DEPTH32F_STENCIL8 : GL_DEPTH_COMPONENT, null, null, null,
                    c == null ? null : c.mod(), c == null ? null : c.className(),
                    c == null ? null : c.methodName(), c == null ? -1 : c.lineNumber()));
        } catch (Throwable ignored) {
        }
    }

    public static void recordCopyDepthFrom(int destFboId, int destWidth, int destHeight, boolean destStencil,
                                           int sourceFboId, int sourceWidth, int sourceHeight, boolean sourceStencil) {
        try {
            // Stack walk only when the two targets disagree on stencil (the mismatch case the ring is for);
            // a matching copy is recorded without a caller so per-frame copies stay cheap.
            Caller c = destStencil == sourceStencil ? null : findCaller(captureFrames());
            push(new FboMutation(SEQ.incrementAndGet(), "copy_depth_from", destFboId, destWidth, destHeight,
                    destStencil, destStencil ? GL_DEPTH32F_STENCIL8 : GL_DEPTH_COMPONENT,
                    sourceFboId, sourceStencil, sourceStencil ? GL_DEPTH32F_STENCIL8 : GL_DEPTH_COMPONENT,
                    c == null ? null : c.mod(), c == null ? null : c.className(),
                    c == null ? null : c.methodName(), c == null ? -1 : c.lineNumber()));
        } catch (Throwable ignored) {
        }
    }

    // ------------------------------------------------------------------
    // Ring buffer and stack helpers
    // ------------------------------------------------------------------

    private static void push(FboMutation mutation) {
        ArrayDeque<FboMutation> ring = RING.get();
        synchronized (ring) {
            if (ring.size() >= RING_CAPACITY) {
                ring.removeFirst();
            }
            ring.addLast(mutation);
        }
    }

    private static List<FboMutation> recentMutations() {
        ArrayDeque<FboMutation> ring = RING.get();
        synchronized (ring) {
            List<FboMutation> all = new ArrayList<>(ring);
            int from = Math.max(0, all.size() - RECENT_LIMIT);
            return new ArrayList<>(all.subList(from, all.size()));
        }
    }

    private static boolean isSkipped(String className) {
        for (String prefix : SKIP_PREFIXES) {
            if (className.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }

    private static List<StackWalker.StackFrame> captureFrames() {
        try {
            return StackWalker.getInstance(StackWalker.Option.RETAIN_CLASS_REFERENCE)
                    .walk(stream -> stream.limit(64).toList());
        } catch (Throwable t) {
            return List.of();
        }
    }

    private static Caller findCaller(List<StackWalker.StackFrame> frames) {
        Caller vanilla = null;
        for (StackWalker.StackFrame f : frames) {
            String cn = f.getClassName();
            if (isSkipped(cn)) {
                continue;
            }
            String mod = null;
            try {
                mod = modIdForClass(f.getDeclaringClass());
            } catch (Throwable ignored) {
            }
            boolean vanillaPackage = cn.startsWith("net.minecraft.") || cn.startsWith("com.mojang.");
            if (mod != null && !"minecraft".equals(mod) && !"neoforge".equals(mod)) {
                return new Caller(mod, cn, f.getMethodName(), f.getLineNumber());
            }
            if (vanilla == null && (vanillaPackage || mod != null)) {
                vanilla = new Caller(mod != null ? mod : "minecraft", cn, f.getMethodName(), f.getLineNumber());
            }
        }
        return vanilla;
    }

    private static String modIdForClass(Class<?> cls) {
        String location = null;
        try {
            CodeSource source = cls.getProtectionDomain().getCodeSource();
            if (source != null && source.getLocation() != null) {
                location = source.getLocation().toString();
            }
        } catch (Throwable ignored) {
        }
        if (location != null) {
            String raw = location;
            String decoded = raw;
            try {
                decoded = URLDecoder.decode(raw.replace("+", "%2B"), StandardCharsets.UTF_8);
            } catch (Throwable ignored) {
            }
            String bestKey = null;
            String bestMod = null;
            for (Map.Entry<String, String> entry : jarToMod().entrySet()) {
                String key = entry.getKey();
                if (key.isEmpty()) {
                    continue;
                }
                if (raw.contains(key) || decoded.contains(key)) {
                    if (bestKey == null || key.length() > bestKey.length()) {
                        bestKey = key;
                        bestMod = entry.getValue();
                    }
                }
            }
            if (bestMod != null) {
                return bestMod;
            }
        }
        String name = cls.getName();
        if (name.startsWith("net.minecraft.") || name.startsWith("com.mojang.")) {
            return "minecraft";
        }
        return null;
    }

    private static Map<String, String> jarToMod() {
        Map<String, String> map = jarToMod;
        if (map != null) {
            return map;
        }
        synchronized (GlForensicsRecorder.class) {
            if (jarToMod == null) {
                TreeMap<String, String> out = new TreeMap<>();
                try {
                    for (IModFileInfo fileInfo : ModList.get().getModFiles()) {
                        if (fileInfo == null) {
                            continue;
                        }
                        IModFile file = fileInfo.getFile();
                        List<IModInfo> mods = fileInfo.getMods();
                        if (file == null || mods == null || mods.isEmpty()) {
                            continue;
                        }
                        String picked = null;
                        for (IModInfo info : mods) {
                            String id = info.getModId();
                            if (id != null && (picked == null || id.compareTo(picked) < 0)) {
                                picked = id;
                            }
                        }
                        if (picked == null) {
                            continue;
                        }
                        String fileName = file.getFileName();
                        if (fileName != null && !fileName.isEmpty()) {
                            out.putIfAbsent(fileName, picked);
                        }
                        try {
                            Path path = file.getFilePath();
                            if (path != null && path.getFileName() != null) {
                                out.putIfAbsent(path.getFileName().toString(), picked);
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                } catch (Throwable t) {
                    LOGGER.warn("gl-forensics: could not build jar->mod map: {}", t.toString());
                }
                if (!out.isEmpty()) {
                    jarToMod = Collections.unmodifiableMap(out);
                }
                return Collections.unmodifiableMap(out);
            }
            return jarToMod;
        }
    }

    // ------------------------------------------------------------------
    // JSON helpers (no external JSON library)
    // ------------------------------------------------------------------

    private static void appendMutation(StringBuilder sb, FboMutation m) {
        sb.append("{\"seq\":").append(m.seq());
        sb.append(",\"event\":");
        jsonString(sb, m.event());
        sb.append(",\"fbo_id\":").append(m.fboId());
        sb.append(",\"width\":").append(m.width());
        sb.append(",\"height\":").append(m.height());
        sb.append(",\"stencil_enabled\":").append(m.stencilEnabled());
        sb.append(",\"depth_format\":").append(m.depthFormat());
        sb.append(",\"source_fbo_id\":").append(m.sourceFboId() == null ? "null" : m.sourceFboId().toString());
        sb.append(",\"source_stencil_enabled\":").append(m.sourceStencilEnabled() == null ? "null" : m.sourceStencilEnabled().toString());
        sb.append(",\"source_depth_format\":").append(m.sourceDepthFormat() == null ? "null" : m.sourceDepthFormat().toString());
        sb.append(",\"caller_mod\":");
        jsonString(sb, m.callerMod());
        sb.append(",\"caller_class\":");
        jsonString(sb, m.callerClass());
        sb.append(",\"caller_method\":");
        jsonString(sb, m.callerMethod());
        sb.append(",\"caller_line\":").append(m.callerLine());
        sb.append('}');
    }

    private static void jsonString(StringBuilder sb, String value) {
        if (value == null) {
            sb.append("null");
            return;
        }
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        sb.append('"');
    }
}
