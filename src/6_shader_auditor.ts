import { gunzipSync } from "node:zlib";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  dirExists,
  fileExists,
  isRecord,
  listDirSorted,
  readTextFileOrNull,
  runCommand,
  stripBom,
} from "./lib/util.ts";
import { parseLogTimestamp } from "./lib/logline.ts";
import { openZip, openZipBuffer } from "./lib/zip.ts";
import type { ZipArchive, ZipEntry } from "./lib/zip.ts";

// ---------------------------------------------------------------------------
// Public report types
// ---------------------------------------------------------------------------

export interface IrisConfigSummary {
  path: string;
  exists: boolean;
  mtime_utc: string | null;
  properties: Record<string, string>;
  enable_shaders: boolean | null;
  shader_pack: string | null;
  max_shadow_render_distance: number | null;
  configured_pack_present: boolean | null;
}

export interface ShaderPackEntry {
  name: string;
  bytes: number;
  kind: "zip" | "directory" | "sidecar" | "other";
}

export interface ShaderDefine {
  name: string;
  value: string | null;
  distinct_values: string[];
  occurrences: number;
}

export interface ShaderSettingsFile {
  entry: string;
  defines: ShaderDefine[];
}

export interface ShaderPackSummary {
  name: string;
  bytes: number;
  kind: "zip" | "directory";
  sidecar_options: Record<string, string> | null;
  shaders_root: string | null;
  shaders_properties: string | null;
  profiles: Record<string, string>;
  shadow_keys: Record<string, string>;
  settings_files: ShaderSettingsFile[];
  errors: string[];
}

export interface ShaderPacksSummary {
  directory: string;
  exists: boolean;
  entries: ShaderPackEntry[];
  packs: ShaderPackSummary[];
  errors: string[];
}

export interface OptionsSummary {
  path: string;
  exists: boolean;
  values: Record<string, string>;
}

export interface GlErrorSummary {
  source: string;
  exists: boolean;
  total: number;
  by_id: Record<string, number>;
  by_message: Record<string, number>;
  first_timestamp: string | null;
  last_timestamp: string | null;
  span_seconds: number | null;
  seconds_with_errors: number;
  mean_per_second_active: number | null;
  peak_per_second: number;
  errors_by_shader_state: {
    disabled: number;
    enabled: number;
    unknown: number;
  };
}

export interface ShaderSegment {
  index: number;
  state: "unknown" | "disabled" | "enabled";
  pack: string | null;
  start_timestamp: string | null;
  end_timestamp: string | null;
  start_line: number;
  duration_seconds: number | null;
  gl_errors: number;
  rate_per_second: number | null;
}

export interface FirstErrorContext {
  source: string;
  line: number;
  timestamp: string | null;
  preceding_lines: string[];
}

export interface NonQuadSpikeSummary {
  second: string | null;
  count: number;
  first_line: number;
  preceding_lines: string[];
}

export interface NonQuadFaceSummary {
  total: number;
  first_timestamp: string | null;
  first_line: number | null;
  peak_per_second: number;
  spike_threshold_per_second: number;
  first_spike: NonQuadSpikeSummary | null;
}

export interface RenderHookJar {
  jar: string;
  disabled: boolean;
  classes_scanned: number;
  hits: Record<string, number>;
  blit_classes: string[];
}

export type GlBlitKind = "gl_blit" | "gl_state_manager_blit" | "copy_depth_from";

export interface GlBlitCall {
  jar: string;
  class: string;
  method: string;
  bytecode_offset: number;
  call: string;
  kind: GlBlitKind;
  mask_constant: number | null;
  mask_name: string | null;
  filter_constant: number | null;
  filter_name: string | null;
  uses_depth_bit: boolean;
  preceding_instructions: string[];
}

export interface NestedJarScan {
  jar: string;
  classes_scanned: number;
  hits: Record<string, number>;
  blit_classes: string[];
}

export interface BytecodeObservation {
  id: "file_metadata_on_client_class" | "setblock_with_sparse_haschunk_guards";
  label: string;
  jar: string;
  disabled: boolean;
  class: string;
  evidence: string;
  remediation: string;
}

export interface RenderHooksSummary {
  tokens: string[];
  mods_dir_exists: boolean;
  jars_scanned: number;
  jars_with_hits: number;
  jars: RenderHookJar[];
  nested_jars_scanned: number;
  nested_jars: NestedJarScan[];
  nested_jars_skipped: Array<{ jar: string; bytes: number }>;
  gl_blit_calls: GlBlitCall[];
  depth_blit_candidates: GlBlitCall[];
  bytecode_observations: BytecodeObservation[];
  javap_errors: string[];
  scan_errors: string[];
}

export interface TurboFpsSummary {
  path: string;
  exists: boolean;
  parse_error: string | null;
  fields: Record<string, unknown>;
  flags: Record<string, unknown>;
}

export interface ShaderReport {
  notes: string[];
  iris: IrisConfigSummary;
  shaderpacks: ShaderPacksSummary;
  options: OptionsSummary;
  gl_errors: GlErrorSummary;
  segments: ShaderSegment[];
  any_errors_with_shaders_disabled: boolean;
  first_error_context: FirstErrorContext | null;
  non_quad_face: NonQuadFaceSummary;
  render_forensics_records: number;
  render_hooks: RenderHooksSummary;
  turbofps: TurboFpsSummary;
}

export interface ShaderAuditOptions {
  /** Text of logs/latest.log already loaded by the caller; null when the file does not exist. */
  latest_log_text: string | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CONTEXT_LINES = 20;
const NON_QUAD_MARKER = "Non-quad face";
const NON_QUAD_SPIKE_THRESHOLD = 50;
const GL_ERROR_MARKER = "GL_INVALID_OPERATION";
const RENDER_FORENSICS_MARKER = "[RENDER_FORENSICS]";
const IRIS_LOG_MARKER = "[Iris/]: ";

const OPTION_KEYS: readonly string[] = [
  "renderDistance",
  "simulationDistance",
  "maxFps",
  "enableVsync",
  "graphicsMode",
];

const TURBOFPS_FLAG_KEYS: readonly string[] = [
  "enabled",
  "entityCulling",
  "entityDistance",
  "occlusionCulling",
  "blockEntityCulling",
  "blockEntityDistance",
  "shadowCulling",
  "shadowEntityDistance",
  "shadowBlockEntityDistance",
  "particleLimit",
  "unfocusedFps",
  "renderScale",
  "renderScalePercent",
  "linearUpscale",
  "upscaleMode",
  "sharpness",
  "dynamicResolution",
  "targetFps",
  "hud",
];

/**
 * Render-hook byte-string tokens. A class file matches a token when it contains
 * every needle. `GL30.glBlitFramebuffer` is a composite: the JVM constant pool
 * stores the owner class (`org/lwjgl/opengl/GL30`) and the method name
 * (`glBlitFramebuffer`) as separate strings, so the literal "GL30.glBlitFramebuffer"
 * never appears in a class file. Both needles must be present instead.
 */
const HOOK_TOKEN_DEFS: ReadonlyArray<{ id: string; needles: string[] }> = [
  { id: "glBlitFramebuffer", needles: ["glBlitFramebuffer"] },
  { id: "glBlitNamedFramebuffer", needles: ["glBlitNamedFramebuffer"] },
  { id: "_glBlitFrameBuffer", needles: ["_glBlitFrameBuffer"] },
  { id: "copyDepthFrom", needles: ["copyDepthFrom"] },
  { id: "glGenFramebuffers", needles: ["glGenFramebuffers"] },
  { id: "glFramebufferTexture", needles: ["glFramebufferTexture"] },
  { id: "GL30.glBlitFramebuffer", needles: ["org/lwjgl/opengl/GL30", "glBlitFramebuffer"] },
  { id: "RenderLevelStageEvent", needles: ["RenderLevelStageEvent"] },
  { id: "PostChain", needles: ["PostChain"] },
  { id: "ShaderInstance", needles: ["ShaderInstance"] },
  { id: "IrisApi", needles: ["IrisApi"] },
];

const HOOK_TOKENS: ReadonlyArray<{ id: string; needles: Buffer[] }> = HOOK_TOKEN_DEFS.map((token) => ({
  id: token.id,
  needles: token.needles.map((needle) => Buffer.from(needle, "latin1")),
}));

/** Tokens whose classes are disassembled with javap -p -c and scanned for blit call sites. */
const BLIT_TOKEN_IDS: ReadonlyArray<string> = [
  "glBlitFramebuffer",
  "glBlitNamedFramebuffer",
  "_glBlitFrameBuffer",
  "copyDepthFrom",
];

/** Nested jar-in-jar entries above this uncompressed size are skipped (limit protects memory). */
const NESTED_JAR_LIMIT = 64 * 1024 * 1024;

const GL_COLOR_BUFFER_BIT = 0x4000; // 16384
const GL_DEPTH_BUFFER_BIT = 0x0100; // 256
const GL_STENCIL_BUFFER_BIT = 0x0400; // 1024
const GL_ALL_BUFFER_BITS = GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT;
const GL_NEAREST = 9728;
const GL_LINEAR = 9729;
const DEFINE_INTEREST_RE = /(shadow|ssao|aosteps|volumetric|(?:^|_)ao(?:_|$)|(?:^|_)vol(?:_|$))/i;
const TIMESTAMP_PREFIX_RE = /^\[([^\]]+)\]/;
const ARCHIVED_SESSION_RE = /^\d{4}-\d{2}-\d{2}-\d+\.log\.gz$/;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedStringRecord(values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(values).sort(compareStrings)) out[key] = values[key] ?? "";
  return out;
}

function sortedCounts(counts: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of [...counts.keys()].sort(compareStrings)) out[key] = counts.get(key) ?? 0;
  return out;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseKeyValueLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (key.length === 0) continue;
    out[key] = line.slice(eq + 1).trim();
  }
  return out;
}

function lineTimestamp(lineText: string): string | null {
  const match = TIMESTAMP_PREFIX_RE.exec(lineText);
  if (match === null || match[1] === undefined) return null;
  return parseLogTimestamp(match[1]) === null ? null : match[1];
}

function precedingLines(rawLines: string[], lineIndexZeroBased: number, count: number = CONTEXT_LINES): string[] {
  const start = Math.max(0, lineIndexZeroBased - count);
  return rawLines.slice(start, lineIndexZeroBased);
}

// ---------------------------------------------------------------------------
// 1. config/iris.properties
// ---------------------------------------------------------------------------

function parseIrisConfig(instanceDir: string, packEntryNames: Set<string>): IrisConfigSummary {
  const relativePath = "config/iris.properties";
  const fullPath = path.join(instanceDir, relativePath);
  const text = readTextFileOrNull(fullPath);
  if (text === null) {
    return {
      path: relativePath,
      exists: false,
      mtime_utc: null,
      properties: {},
      enable_shaders: null,
      shader_pack: null,
      max_shadow_render_distance: null,
      configured_pack_present: null,
    };
  }
  const properties = sortedStringRecord(parseKeyValueLines(text));
  let mtimeUtc: string | null = null;
  try {
    mtimeUtc = statSync(fullPath).mtime.toISOString();
  } catch {
    mtimeUtc = null;
  }
  const enableRaw = properties["enableShaders"];
  const enableShaders = enableRaw === "true" ? true : enableRaw === "false" ? false : null;
  const packRaw = properties["shaderPack"];
  const shaderPack = packRaw !== undefined && packRaw.length > 0 ? packRaw : null;
  const shadowRaw = properties["maxShadowRenderDistance"];
  const shadowDistance = shadowRaw !== undefined && shadowRaw.length > 0 && Number.isFinite(Number(shadowRaw))
    ? Number(shadowRaw)
    : null;
  const configuredPackPresent = shaderPack === null ? null : packEntryNames.has(shaderPack);
  return {
    path: relativePath,
    exists: true,
    mtime_utc: mtimeUtc,
    properties,
    enable_shaders: enableShaders,
    shader_pack: shaderPack,
    max_shadow_render_distance: shadowDistance,
    configured_pack_present: configuredPackPresent,
  };
}

// ---------------------------------------------------------------------------
// 2. shaderpacks/
// ---------------------------------------------------------------------------

interface PackFs {
  entries: string[];
  readText(name: string): string | null;
  close(): void;
}

function listFilesRecursive(dir: string, prefix: string): string[] {
  const out: string[] = [];
  for (const name of listDirSorted(dir)) {
    const full = path.join(dir, name);
    if (dirExists(full)) {
      out.push(...listFilesRecursive(full, `${prefix}${name}/`));
    } else if (fileExists(full)) {
      out.push(`${prefix}${name}`);
    }
  }
  return out;
}

function openPackFs(fullPath: string): PackFs {
  if (dirExists(fullPath)) {
    const entries = listFilesRecursive(fullPath, "").sort(compareStrings);
    return {
      entries,
      readText(name: string): string | null {
        return readTextFileOrNull(path.join(fullPath, ...name.split("/")));
      },
      close(): void {
        // nothing to close for a directory pack
      },
    };
  }
  const zip: ZipArchive = openZip(fullPath);
  const byName = new Map<string, ZipEntry>();
  const entries: string[] = [];
  for (const entry of zip.entries) {
    byName.set(entry.name, entry);
    entries.push(entry.name);
  }
  entries.sort(compareStrings);
  return {
    entries,
    readText(name: string): string | null {
      const entry = byName.get(name);
      if (entry === undefined) return null;
      return zip.readText(entry);
    },
    close(): void {
      zip.close();
    },
  };
}

function parseShadersProperties(text: string): { profiles: Record<string, string>; shadow_keys: Record<string, string> } {
  const profiles: Record<string, string> = {};
  const shadowKeys: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key.length === 0) continue;
    if (/^profile\./i.test(key)) {
      profiles[key.slice("profile.".length)] = value;
      continue;
    }
    if (/shadow/i.test(key)) {
      shadowKeys[key] = value;
    }
  }
  return { profiles: sortedStringRecord(profiles), shadow_keys: sortedStringRecord(shadowKeys) };
}

interface DefineAggregate {
  first: string | null;
  values: Set<string>;
  occurrences: number;
}

function extractDefines(text: string): ShaderDefine[] {
  const aggregates = new Map<string, DefineAggregate>();
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^\s*#define\s+([A-Za-z_][A-Za-z0-9_]*)(?:[ \t]+(.*))?$/.exec(rawLine);
    if (match === null) continue;
    const name = match[1];
    if (name === undefined) continue;
    if (!DEFINE_INTEREST_RE.test(name)) continue;
    let valueRaw = (match[2] ?? "").trim();
    const commentIndex = valueRaw.indexOf("//");
    if (commentIndex >= 0) valueRaw = valueRaw.slice(0, commentIndex).trim();
    const value = valueRaw.length === 0 ? null : valueRaw;
    const existing = aggregates.get(name);
    if (existing === undefined) {
      aggregates.set(name, { first: value, values: new Set<string>(value === null ? [] : [value]), occurrences: 1 });
    } else {
      existing.occurrences += 1;
      if (value !== null) existing.values.add(value);
    }
  }
  const out: ShaderDefine[] = [];
  for (const name of [...aggregates.keys()].sort(compareStrings)) {
    const agg = aggregates.get(name);
    if (agg === undefined) continue;
    out.push({
      name,
      value: agg.first,
      distinct_values: [...agg.values].sort(compareStrings),
      occurrences: agg.occurrences,
    });
  }
  return out;
}

function relativeShaderPath(root: string, entry: string): string | null {
  const prefix = `${root}/`;
  if (!entry.startsWith(prefix)) return null;
  return entry.slice(prefix.length);
}

function parseShaderPack(
  shaderpacksDir: string,
  name: string,
  bytes: number,
  kind: "zip" | "directory",
  entries: string[],
): ShaderPackSummary {
  const errors: string[] = [];
  const packPath = path.join(shaderpacksDir, name);
  let packFs: PackFs | null = null;
  try {
    packFs = openPackFs(packPath);
  } catch (error) {
    errors.push(`could not open shaderpack ${name}: ${errorMessage(error)}`);
  }

  const sidecarName = `${name}.txt`;
  let sidecarOptions: Record<string, string> | null = null;
  if (entries.includes(sidecarName)) {
    const sidecarText = readTextFileOrNull(path.join(shaderpacksDir, sidecarName));
    if (sidecarText !== null) sidecarOptions = sortedStringRecord(parseKeyValueLines(sidecarText));
  }

  const summary: ShaderPackSummary = {
    name,
    bytes,
    kind,
    sidecar_options: sidecarOptions,
    shaders_root: null,
    shaders_properties: null,
    profiles: {},
    shadow_keys: {},
    settings_files: [],
    errors,
  };
  if (packFs === null) return summary;

  try {
    // Locate shaders/shaders.properties at the root or one nested folder deep.
    const candidates = packFs.entries
      .filter((entry) => /(?:^|\/)shaders\/shaders\.properties$/.test(entry))
      .sort((a, b) => {
        const depthDiff = a.split("/").length - b.split("/").length;
        return depthDiff !== 0 ? depthDiff : compareStrings(a, b);
      });
    const chosen = candidates[0];
    if (chosen !== undefined) {
      const root = chosen.slice(0, chosen.length - "/shaders.properties".length);
      summary.shaders_root = root;
      summary.shaders_properties = chosen;
      try {
        const propsText = packFs.readText(chosen);
        if (propsText === null) {
          errors.push(`could not read ${chosen} from ${name}`);
        } else {
          const parsed = parseShadersProperties(propsText);
          summary.profiles = parsed.profiles;
          summary.shadow_keys = parsed.shadow_keys;
        }
      } catch (error) {
        errors.push(`could not read ${chosen} from ${name}: ${errorMessage(error)}`);
      }
      for (const entry of packFs.entries) {
        const rel = relativeShaderPath(root, entry);
        if (rel === null) continue;
        if (rel !== "Settings.glsl" && rel !== "lib/config.glsl") continue;
        try {
          const text = packFs.readText(entry);
          if (text === null) {
            errors.push(`could not read ${entry} from ${name}`);
            continue;
          }
          summary.settings_files.push({ entry, defines: extractDefines(text) });
        } catch (error) {
          errors.push(`could not read ${entry} from ${name}: ${errorMessage(error)}`);
        }
      }
      summary.settings_files.sort((a, b) => compareStrings(a.entry, b.entry));
    } else {
      errors.push(`no shaders/shaders.properties found in ${name}`);
    }
  } finally {
    packFs.close();
  }
  return summary;
}

function parseShaderPacks(instanceDir: string): ShaderPacksSummary {
  const relativeDir = "shaderpacks";
  const shaderpacksDir = path.join(instanceDir, relativeDir);
  if (!dirExists(shaderpacksDir)) {
    return { directory: relativeDir, exists: false, entries: [], packs: [], errors: [] };
  }
  const errors: string[] = [];
  const entries: ShaderPackEntry[] = [];
  for (const name of listDirSorted(shaderpacksDir)) {
    const full = path.join(shaderpacksDir, name);
    let bytes = 0;
    let kind: ShaderPackEntry["kind"] = "other";
    if (dirExists(full)) {
      kind = "directory";
    } else {
      try {
        bytes = statSync(full).size;
      } catch (error) {
        bytes = 0;
        errors.push(`could not stat ${name}: ${errorMessage(error)}`);
      }
      if (name.endsWith(".zip")) kind = "zip";
      else if (name.endsWith(".txt")) kind = "sidecar";
    }
    entries.push({ name, bytes, kind });
  }
  const packs: ShaderPackSummary[] = [];
  for (const entry of entries) {
    if (entry.kind !== "zip" && entry.kind !== "directory") continue;
    packs.push(parseShaderPack(shaderpacksDir, entry.name, entry.bytes, entry.kind, entries.map((e) => e.name)));
  }
  return { directory: relativeDir, exists: true, entries, packs, errors };
}

// ---------------------------------------------------------------------------
// 3. options.txt
// ---------------------------------------------------------------------------

function parseOptions(instanceDir: string): OptionsSummary {
  const relativePath = "options.txt";
  const text = readTextFileOrNull(path.join(instanceDir, relativePath));
  if (text === null) return { path: relativePath, exists: false, values: {} };
  const values: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const idx = rawLine.indexOf(":");
    if (idx < 0) continue;
    const key = rawLine.slice(0, idx).trim();
    if (!OPTION_KEYS.includes(key)) continue;
    values[key] = rawLine.slice(idx + 1).trim();
  }
  return { path: relativePath, exists: true, values: sortedStringRecord(values) };
}

// ---------------------------------------------------------------------------
// 4. logs/latest.log: GL errors, Iris state segments, contexts
// ---------------------------------------------------------------------------

interface GlErrorOccurrence {
  line: number;
  timestamp: string | null;
  epoch_ms: number | null;
}

interface StateEvent {
  line: number;
  timestamp: string | null;
  epoch_ms: number | null;
  state: "disabled" | "enabled";
  pack: string | null;
}

interface NonQuadOccurrence {
  line: number;
  timestamp: string | null;
  epoch_ms: number | null;
}

interface LatestLogScan {
  exists: boolean;
  raw_lines: string[];
  first_timestamp: string | null;
  first_epoch_ms: number | null;
  last_timestamp: string | null;
  last_epoch_ms: number | null;
  gl_errors: GlErrorOccurrence[];
  gl_by_id: Map<string, number>;
  gl_by_message: Map<string, number>;
  gl_per_second: Map<number, number>;
  state_events: StateEvent[];
  non_quad: NonQuadOccurrence[];
  non_quad_per_second: Map<number, number>;
  non_quad_first_by_second: Map<number, { line: number; timestamp: string | null }>;
  render_forensics_records: number;
}

function emptyScan(): LatestLogScan {
  return {
    exists: false,
    raw_lines: [],
    first_timestamp: null,
    first_epoch_ms: null,
    last_timestamp: null,
    last_epoch_ms: null,
    gl_errors: [],
    gl_by_id: new Map<string, number>(),
    gl_by_message: new Map<string, number>(),
    gl_per_second: new Map<number, number>(),
    state_events: [],
    non_quad: [],
    non_quad_per_second: new Map<number, number>(),
    non_quad_first_by_second: new Map<number, { line: number; timestamp: string | null }>(),
    render_forensics_records: 0,
  };
}

function scanLatestLog(text: string | null): LatestLogScan {
  if (text === null) return emptyScan();
  const scan = emptyScan();
  scan.exists = true;
  const rawLines = text.split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i] ?? "";
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    rawLines[i] = line;

    let timestamp: string | null = null;
    let epoch: number | null = null;
    const tsMatch = TIMESTAMP_PREFIX_RE.exec(line);
    if (tsMatch !== null && tsMatch[1] !== undefined) {
      const parsed = parseLogTimestamp(tsMatch[1]);
      if (parsed !== null) {
        timestamp = tsMatch[1];
        epoch = parsed;
      }
    }
    if (epoch !== null) {
      if (scan.first_epoch_ms === null) {
        scan.first_epoch_ms = epoch;
        scan.first_timestamp = timestamp;
      }
      scan.last_epoch_ms = epoch;
      scan.last_timestamp = timestamp;
    }

    if (line.includes(GL_ERROR_MARKER)) {
      scan.gl_errors.push({ line: i + 1, timestamp, epoch_ms: epoch });
      const idMatch = /\bid=(\d+)/.exec(line);
      const id = idMatch?.[1] ?? "unknown";
      const msgMatch = /message='([^']*)'/.exec(line);
      const message = msgMatch?.[1] ?? "unknown";
      scan.gl_by_id.set(id, (scan.gl_by_id.get(id) ?? 0) + 1);
      scan.gl_by_message.set(message, (scan.gl_by_message.get(message) ?? 0) + 1);
      if (epoch !== null) {
        const second = Math.floor(epoch / 1000);
        scan.gl_per_second.set(second, (scan.gl_per_second.get(second) ?? 0) + 1);
      }
    }

    const irisIndex = line.indexOf(IRIS_LOG_MARKER);
    if (irisIndex >= 0) {
      const message = line.slice(irisIndex + IRIS_LOG_MARKER.length);
      const packMatch = /^Using shaderpack:\s*(.+?)\s*$/.exec(message);
      if (packMatch !== null && packMatch[1] !== undefined) {
        scan.state_events.push({ line: i + 1, timestamp, epoch_ms: epoch, state: "enabled", pack: packMatch[1] });
      } else if (/^Shaders are disabled\b/.test(message)) {
        scan.state_events.push({ line: i + 1, timestamp, epoch_ms: epoch, state: "disabled", pack: null });
      }
    }

    if (line.includes(NON_QUAD_MARKER)) {
      scan.non_quad.push({ line: i + 1, timestamp, epoch_ms: epoch });
      if (epoch !== null) {
        const second = Math.floor(epoch / 1000);
        scan.non_quad_per_second.set(second, (scan.non_quad_per_second.get(second) ?? 0) + 1);
        if (!scan.non_quad_first_by_second.has(second)) {
          scan.non_quad_first_by_second.set(second, { line: i + 1, timestamp });
        }
      }
    }

    if (line.includes(RENDER_FORENSICS_MARKER)) {
      scan.render_forensics_records += 1;
    }
  }

  scan.raw_lines = rawLines;
  return scan;
}

interface SegmentBuildResult {
  segments: ShaderSegment[];
  errors_by_shader_state: { disabled: number; enabled: number; unknown: number };
}

function buildSegments(scan: LatestLogScan): SegmentBuildResult {
  interface Seed {
    start_line: number;
    state: "unknown" | "disabled" | "enabled";
    pack: string | null;
    timestamp: string | null;
    epoch_ms: number | null;
  }
  const seeds: Seed[] = [];
  const firstEvent = scan.state_events[0];
  if (firstEvent === undefined || firstEvent.line > 1) {
    seeds.push({
      start_line: 1,
      state: "unknown",
      pack: null,
      timestamp: scan.first_timestamp,
      epoch_ms: scan.first_epoch_ms,
    });
  }
  for (const event of scan.state_events) {
    seeds.push({
      start_line: event.line,
      state: event.state,
      pack: event.pack,
      timestamp: event.timestamp,
      epoch_ms: event.epoch_ms,
    });
  }
  if (seeds.length === 0) {
    seeds.push({
      start_line: 1,
      state: "unknown",
      pack: null,
      timestamp: scan.first_timestamp,
      epoch_ms: scan.first_epoch_ms,
    });
  }

  const segments: ShaderSegment[] = [];
  const errorsByState = { disabled: 0, enabled: 0, unknown: 0 };
  for (let i = 0; i < seeds.length; i += 1) {
    const seed = seeds[i];
    if (seed === undefined) continue;
    const next = i + 1 < seeds.length ? seeds[i + 1] : undefined;
    const endLineExclusive = next !== undefined ? next.start_line : Number.POSITIVE_INFINITY;
    const endTimestamp = next !== undefined ? next.timestamp : scan.last_timestamp;
    const endEpoch = next !== undefined ? next.epoch_ms : scan.last_epoch_ms;
    let glCount = 0;
    for (const error of scan.gl_errors) {
      if (error.line >= seed.start_line && error.line < endLineExclusive) glCount += 1;
    }
    const duration =
      seed.epoch_ms !== null && endEpoch !== null ? round3(Math.max(0, (endEpoch - seed.epoch_ms) / 1000)) : null;
    const segment: ShaderSegment = {
      index: i + 1,
      state: seed.state,
      pack: seed.pack,
      start_timestamp: seed.timestamp,
      end_timestamp: endTimestamp,
      start_line: seed.start_line,
      duration_seconds: duration,
      gl_errors: glCount,
      rate_per_second: duration !== null && duration > 0 ? round3(glCount / duration) : null,
    };
    segments.push(segment);
    if (seed.state === "disabled") errorsByState.disabled += glCount;
    else if (seed.state === "enabled") errorsByState.enabled += glCount;
    else errorsByState.unknown += glCount;
  }
  return { segments, errors_by_shader_state: errorsByState };
}

function summarizeGlErrors(scan: LatestLogScan, byState: { disabled: number; enabled: number; unknown: number }): GlErrorSummary {
  let peak = 0;
  let bucketTotal = 0;
  for (const count of scan.gl_per_second.values()) {
    bucketTotal += count;
    if (count > peak) peak = count;
  }
  const activeSeconds = scan.gl_per_second.size;
  const first = scan.gl_errors[0];
  const last = scan.gl_errors[scan.gl_errors.length - 1];
  const firstErrorEpoch = first?.epoch_ms ?? null;
  const lastErrorEpoch = last?.epoch_ms ?? null;
  const spanSeconds =
    firstErrorEpoch !== null && lastErrorEpoch !== null
      ? round3((lastErrorEpoch - firstErrorEpoch) / 1000)
      : null;
  return {
    source: "logs/latest.log",
    exists: scan.exists,
    total: scan.gl_errors.length,
    by_id: sortedCounts(scan.gl_by_id),
    by_message: sortedCounts(scan.gl_by_message),
    first_timestamp: first?.timestamp ?? null,
    last_timestamp: last?.timestamp ?? null,
    span_seconds: spanSeconds,
    seconds_with_errors: activeSeconds,
    mean_per_second_active: activeSeconds > 0 ? round3(bucketTotal / activeSeconds) : null,
    peak_per_second: peak,
    errors_by_shader_state: byState,
  };
}

interface ArchivedContextResult {
  context: FirstErrorContext | null;
  archive_errors: string[];
}

function findFirstErrorContext(instanceDir: string, scan: LatestLogScan): ArchivedContextResult {
  if (scan.gl_errors.length > 0) {
    const first = scan.gl_errors[0];
    if (first !== undefined) {
      return {
        context: {
          source: "logs/latest.log",
          line: first.line,
          timestamp: first.timestamp,
          preceding_lines: precedingLines(scan.raw_lines, first.line - 1),
        },
        archive_errors: [],
      };
    }
  }
  const logsDir = path.join(instanceDir, "logs");
  if (!dirExists(logsDir)) return { context: null, archive_errors: [] };
  const candidates: Array<{ name: string; mtime: number }> = [];
  const archiveErrors: string[] = [];
  for (const name of listDirSorted(logsDir)) {
    if (!ARCHIVED_SESSION_RE.test(name)) continue;
    try {
      candidates.push({ name, mtime: statSync(path.join(logsDir, name)).mtimeMs });
    } catch (error) {
      archiveErrors.push(`${name}: ${errorMessage(error)}`);
    }
  }
  candidates.sort((a, b) => (b.mtime !== a.mtime ? b.mtime - a.mtime : compareStrings(b.name, a.name)));
  for (const candidate of candidates) {
    try {
      const text = gunzipSync(readFileSync(path.join(logsDir, candidate.name))).toString("utf8");
      const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
      const index = lines.findIndex((l) => l.includes(GL_ERROR_MARKER));
      if (index < 0) continue;
      return {
        context: {
          source: `logs/${candidate.name}`,
          line: index + 1,
          timestamp: lineTimestamp(lines[index] ?? ""),
          preceding_lines: precedingLines(lines, index),
        },
        archive_errors: archiveErrors,
      };
    } catch (error) {
      archiveErrors.push(`${candidate.name}: ${errorMessage(error)}`);
    }
  }
  return { context: null, archive_errors: archiveErrors };
}

function summarizeNonQuad(scan: LatestLogScan): NonQuadFaceSummary {
  let peak = 0;
  for (const count of scan.non_quad_per_second.values()) {
    if (count > peak) peak = count;
  }
  const first = scan.non_quad[0];
  let firstSpike: NonQuadSpikeSummary | null = null;
  for (const occurrence of scan.non_quad) {
    if (occurrence.epoch_ms === null) continue;
    const second = Math.floor(occurrence.epoch_ms / 1000);
    const count = scan.non_quad_per_second.get(second) ?? 0;
    if (count < NON_QUAD_SPIKE_THRESHOLD) continue;
    const firstInfo = scan.non_quad_first_by_second.get(second);
    const line = firstInfo?.line ?? occurrence.line;
    const ts = firstInfo?.timestamp ?? occurrence.timestamp;
    const dot = ts === null ? -1 : ts.indexOf(".");
    firstSpike = {
      second: ts === null ? null : dot >= 0 ? ts.slice(0, dot) : ts,
      count,
      first_line: line,
      preceding_lines: precedingLines(scan.raw_lines, line - 1),
    };
    break;
  }
  return {
    total: scan.non_quad.length,
    first_timestamp: first?.timestamp ?? null,
    first_line: first?.line ?? null,
    peak_per_second: peak,
    spike_threshold_per_second: NON_QUAD_SPIKE_THRESHOLD,
    first_spike: firstSpike,
  };
}

// ---------------------------------------------------------------------------
// 5. Mod render-hook inventory (class-file byte scan + javap blit masks)
// ---------------------------------------------------------------------------

interface JavapInstruction {
  offset: number;
  op: string;
  rest: string;
  raw: string;
}

function isBranchOp(op: string): boolean {
  return (
    op === "goto" ||
    op === "goto_w" ||
    op === "tableswitch" ||
    op === "lookupswitch" ||
    op === "jsr" ||
    op === "jsr_w" ||
    op === "ret" ||
    /^if/.test(op)
  );
}

/** For a branch instruction, the absolute bytecode offset it may jump to (javap -c prints the target as the first operand). */
function branchTargetOffset(op: string, rest: string): number | null {
  if (!isBranchOp(op)) return null;
  const match = /^(-?\d+)\b/.exec(rest.trim());
  if (match?.[1] === undefined) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function intPushValue(op: string, rest: string): number | null {
  if (op === "iconst_m1") return -1;
  if (/^iconst_[0-5]$/.test(op)) return Number(op.slice(-1));
  if (op === "bipush" || op === "sipush") {
    const match = /^(-?\d+)/.exec(rest.trim());
    if (match?.[1] === undefined) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
  }
  if (op === "ldc" || op === "ldc_w" || op === "ldc2_w") {
    const match = /\/\/\s*int\s+(-?\d+)/.exec(rest);
    if (match?.[1] === undefined) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function isGlBlitMaskConstant(value: number): boolean {
  return value > 0 && (value & ~GL_ALL_BUFFER_BITS) === 0;
}

function glBlitMaskName(value: number): string | null {
  if (!isGlBlitMaskConstant(value)) return null;
  const parts: string[] = [];
  if ((value & GL_COLOR_BUFFER_BIT) !== 0) parts.push("GL_COLOR_BUFFER_BIT");
  if ((value & GL_DEPTH_BUFFER_BIT) !== 0) parts.push("GL_DEPTH_BUFFER_BIT");
  if ((value & GL_STENCIL_BUFFER_BIT) !== 0) parts.push("GL_STENCIL_BUFFER_BIT");
  return parts.length === 0 ? null : parts.join(" | ");
}

function glFilterName(value: number | null): string | null {
  if (value === GL_NEAREST) return "GL_NEAREST";
  if (value === GL_LINEAR) return "GL_LINEAR";
  return null;
}

function parseJavapBlitCalls(stdout: string, jarName: string): GlBlitCall[] {
  const lines = stdout.split(/\r?\n/);
  const calls: GlBlitCall[] = [];
  let currentClass: string | null = null;
  let currentMethod: string | null = null;
  let instructions: JavapInstruction[] = [];

  const flush = (): void => {
    if (currentClass === null || currentMethod === null || instructions.length === 0) return;
    for (let idx = 0; idx < instructions.length; idx += 1) {
      const ins = instructions[idx];
      if (ins === undefined) continue;
      const isDirect = ins.rest.includes("glBlitFramebuffer") || ins.rest.includes("glBlitNamedFramebuffer");
      const isGlStateManager = ins.rest.includes("_glBlitFrameBuffer");
      const isCopyDepthFrom = ins.rest.includes("copyDepthFrom");
      if (!isDirect && !isGlStateManager && !isCopyDepthFrom) continue;
      const targetMatch = /\/\/\s*(?:Interface)?Method\s+([^\s:]+)/.exec(ins.rest);
      if (targetMatch?.[1] === undefined) continue;
      const callTarget = targetMatch[1];
      let mask: number | null = null;
      let filter: number | null = null;
      const kind: GlBlitKind = isCopyDepthFrom ? "copy_depth_from" : isGlStateManager ? "gl_state_manager_blit" : "gl_blit";
      const windowStart = Math.max(0, idx - 32);
      if (isCopyDepthFrom) {
        // Vanilla 1.21.1 RenderTarget.copyDepthFrom blits GL_DEPTH_BUFFER_BIT with GL_NEAREST.
        mask = GL_DEPTH_BUFFER_BIT;
        filter = GL_NEAREST;
      }
      for (let j = idx - 1; j >= windowStart && !isCopyDepthFrom; j -= 1) {
        const prev = instructions[j];
        if (prev === undefined) continue;
        const value = intPushValue(prev.op, prev.rest);
        if (value === null) continue;
        // Only attribute a constant that reaches the call through straight-line code:
        // no branch instruction between the push and the call, and the push is not itself
        // a branch target. Branch-selected values stay n/a.
        let ambiguous = false;
        for (let k = j + 1; k < idx; k += 1) {
          const between = instructions[k];
          if (between !== undefined && isBranchOp(between.op)) {
            ambiguous = true;
            break;
          }
        }
        if (!ambiguous) {
          for (let k = j - 1; k >= windowStart; k -= 1) {
            const earlier = instructions[k];
            if (earlier === undefined) continue;
            if (branchTargetOffset(earlier.op, earlier.rest) === prev.offset) {
              ambiguous = true;
              break;
            }
          }
        }
        if (ambiguous) continue;
        if (mask === null && isGlBlitMaskConstant(value)) {
          mask = value;
          if (filter !== null) break;
          continue;
        }
        if (filter === null && (value === GL_NEAREST || value === GL_LINEAR)) {
          filter = value;
          if (mask !== null) break;
        }
      }
      calls.push({
        jar: jarName,
        class: currentClass,
        method: currentMethod,
        bytecode_offset: ins.offset,
        call: callTarget,
        kind,
        mask_constant: mask,
        mask_name: mask === null ? null : glBlitMaskName(mask),
        filter_constant: filter,
        filter_name: glFilterName(filter),
        uses_depth_bit: mask !== null && (mask & GL_DEPTH_BUFFER_BIT) !== 0,
        preceding_instructions: instructions.slice(Math.max(0, idx - 6), idx).map((item) => item.raw.trim()),
      });
    }
  };

  for (const line of lines) {
    const classMatch = /^(?:public |protected |private |abstract |final |static |strictfp |sealed |non-sealed )*(?:class|interface|enum|record|@interface)\s+([\w.$]+)/.exec(line);
    if (classMatch?.[1] !== undefined && !line.startsWith(" ")) {
      flush();
      currentClass = classMatch[1];
      currentMethod = null;
      instructions = [];
      continue;
    }
    if (/^  \S/.test(line) && line.trimEnd().endsWith(";")) {
      const trimmed = line.trim();
      if (trimmed === "static {};") {
        flush();
        currentMethod = "<clinit>";
        instructions = [];
        continue;
      }
      const parenIndex = trimmed.indexOf("(");
      if (parenIndex > 0) {
        flush();
        const head = trimmed.slice(0, parenIndex);
        const nameToken = head.split(/\s+/).pop() ?? head;
        const simpleClass = currentClass === null ? null : currentClass.slice(currentClass.lastIndexOf(".") + 1);
        currentMethod = simpleClass !== null && nameToken === simpleClass ? "<init>" : nameToken;
        instructions = [];
        continue;
      }
    }
    const instructionMatch = /^\s+(\d+):\s+(\S+)(?:\s+(.*))?$/.exec(line);
    if (
      instructionMatch?.[1] !== undefined &&
      instructionMatch[2] !== undefined &&
      /^[a-z][a-z0-9_]*$/.test(instructionMatch[2])
    ) {
      instructions.push({
        offset: Number(instructionMatch[1]),
        op: instructionMatch[2],
        rest: instructionMatch[3] ?? "",
        raw: line,
      });
    }
  }
  flush();
  return calls;
}

const FILE_METADATA_METHODS: ReadonlyArray<string> = ["isFile", "lastModified", "length"];

/** True when the class name looks like client-side code (a heuristic, stated as such in the observation). */
function looksLikeClientClass(className: string): boolean {
  const dotted = className.replace(/\//g, ".");
  return /(?:^|\.)client(?:\.|$)/i.test(dotted) || /(?:Renderer|Render|Screen|Gui|Hud|Shader|Sky|Weather|Config)/.test(dotted);
}

/** Count javap -p -c call sites (`invoke* ... Name.method:`) to a method name (simple name match). */
export function countJavapInvocations(stdout: string, methodName: string): number {
  let count = 0;
  const re = new RegExp(`\\binvoke\\w+\\s+\\S+\\s+//\\s+(?:Interface)?Method\\s+[\\w$/\\.]+\\.${methodName}:`, "g");
  for (const line of stdout.split(/\r?\n/)) {
    re.lastIndex = 0;
    if (re.test(line)) count += 1;
  }
  return count;
}

/** Split `javap -p -c` output into per-class bodies (`public class X ...` header lines). */
export function splitJavapClassSections(stdout: string): Array<{ className: string; body: string }> {
  const sections: Array<{ className: string; body: string }> = [];
  let current: { className: string; lines: string[] } | null = null;
  const headerRe = /^(?:public |protected |private |abstract |final |static |strictfp |sealed |non-sealed )*(?:class|interface|enum|record|@interface)\s+([\w.$]+)/;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith(" ") && line.trim().length > 0) {
      const m = headerRe.exec(line);
      if (m?.[1] !== undefined) {
        if (current !== null) sections.push({ className: current.className, body: current.lines.join("\n") });
        current = { className: m[1], lines: [line] };
        continue;
      }
    }
    if (current !== null) current.lines.push(line);
  }
  if (current !== null) sections.push({ className: current.className, body: current.lines.join("\n") });
  return sections;
}

async function scanRenderHooks(instanceDir: string): Promise<RenderHooksSummary> {
  const modsDir = path.join(instanceDir, "mods");
  const scanErrors: string[] = [];
  const javapErrors: string[] = [];
  const jars: RenderHookJar[] = [];
  const nestedJars: NestedJarScan[] = [];
  const nestedSkipped: Array<{ jar: string; bytes: number }> = [];
  const allCalls: GlBlitCall[] = [];
  const observations: BytecodeObservation[] = [];
  let jarsScanned = 0;
  let nestedJarsScanned = 0;

  if (dirExists(modsDir)) {
    const jarNames = listDirSorted(modsDir).filter((name) => name.endsWith(".jar") || name.endsWith(".jar.disabled"));
    for (const name of jarNames) {
      const fullPath = path.join(modsDir, name);
      if (!fileExists(fullPath)) continue;
      const disabled = name.endsWith(".jar.disabled");
      let zip: ZipArchive | null = null;
      try {
        zip = openZip(fullPath);
        jarsScanned += 1;
        const classEntries = zip.entries
          .filter((entry) => entry.name.endsWith(".class"))
          .sort((a, b) => compareStrings(a.name, b.name));
        const hits = new Map<string, number>();
        const blitClasses: string[] = [];
        const fileMetadataCandidates: string[] = [];
        const setBlockCandidates: string[] = [];
        let classesScanned = 0;
        for (const entry of classEntries) {
          let data: Buffer;
          try {
            data = zip.read(entry);
          } catch (error) {
            scanErrors.push(`${name}: ${entry.name}: ${errorMessage(error)}`);
            continue;
          }
          classesScanned += 1;
          const matchedTokens: string[] = [];
          for (const token of HOOK_TOKENS) {
            if (token.needles.every((needle) => data.indexOf(needle) >= 0)) matchedTokens.push(token.id);
          }
          for (const id of matchedTokens) hits.set(id, (hits.get(id) ?? 0) + 1);
          if (matchedTokens.some((id) => BLIT_TOKEN_IDS.includes(id))) {
            blitClasses.push(entry.name.slice(0, -".class".length).replace(/\//g, "."));
          }
          const className = entry.name.slice(0, -".class".length).replace(/\//g, ".");
          if (
            data.indexOf(Buffer.from("java/io/File")) >= 0 &&
            FILE_METADATA_METHODS.some((method) => data.indexOf(Buffer.from(method)) >= 0) &&
            looksLikeClientClass(className)
          ) {
            fileMetadataCandidates.push(className);
          }
          if (data.indexOf(Buffer.from("setBlock")) >= 0 && data.indexOf(Buffer.from("hasChunk")) >= 0) {
            setBlockCandidates.push(className);
          }
        }
        blitClasses.sort(compareStrings);
        fileMetadataCandidates.sort(compareStrings);
        setBlockCandidates.sort(compareStrings);
        for (const className of fileMetadataCandidates) {
          observations.push({
            id: "file_metadata_on_client_class",
            label: "client-side class references java.io.File metadata methods (isFile / lastModified / length) — a stat per call",
            jar: name,
            disabled,
            class: className,
            evidence: "class constant pool contains java/io/File and at least one of isFile, lastModified, length; class name matches a client-side pattern (lead, not a measurement)",
            remediation:
              "If the class runs on the render thread or a tick, derive the value once and refresh on a config-change event or a short TTL; see ShaderPackStateMemoMixin in fixes-and-resolutions/patches/frame-budget-compat/ and profiles/diagnostic spark_profiler render_thread_filesystem_stat.",
          });
        }

        // Jar-in-jar nested archives (e.g. sodium ships its classes under META-INF/jarjar/).
        const nestedEntries = zip.entries
          .filter((entry) => entry.name.toLowerCase().endsWith(".jar"))
          .sort((a, b) => compareStrings(a.name, b.name));
        for (const nestedEntry of nestedEntries) {
          if (nestedEntry.uncompressed_size > NESTED_JAR_LIMIT) {
            nestedSkipped.push({ jar: `${name}!${nestedEntry.name}`, bytes: nestedEntry.uncompressed_size });
            continue;
          }
          nestedJarsScanned += 1;
          let nestedZip: ZipArchive | null = null;
          try {
            nestedZip = openZipBuffer(zip.read(nestedEntry), `${name}!${nestedEntry.name}`);
            const nestedClassEntries = nestedZip.entries
              .filter((entry) => entry.name.endsWith(".class"))
              .sort((a, b) => compareStrings(a.name, b.name));
            const nestedHits = new Map<string, number>();
            const nestedBlitClasses: string[] = [];
            let nestedClassesScanned = 0;
            for (const nestedClassEntry of nestedClassEntries) {
              let data: Buffer;
              try {
                data = nestedZip.read(nestedClassEntry);
              } catch (error) {
                scanErrors.push(`${name}!${nestedEntry.name}: ${nestedClassEntry.name}: ${errorMessage(error)}`);
                continue;
              }
              nestedClassesScanned += 1;
              const matched: string[] = [];
              for (const token of HOOK_TOKENS) {
                if (token.needles.every((needle) => data.indexOf(needle) >= 0)) matched.push(token.id);
              }
              for (const id of matched) nestedHits.set(id, (nestedHits.get(id) ?? 0) + 1);
              if (matched.some((id) => BLIT_TOKEN_IDS.includes(id))) {
                nestedBlitClasses.push(nestedClassEntry.name.slice(0, -".class".length).replace(/\//g, "."));
              }
            }
            nestedBlitClasses.sort(compareStrings);
            if (nestedHits.size > 0) {
              nestedJars.push({
                jar: `${name}!${nestedEntry.name}`,
                classes_scanned: nestedClassesScanned,
                hits: sortedCounts(nestedHits),
                blit_classes: nestedBlitClasses,
              });
            }
          } catch (error) {
            scanErrors.push(`${name}!${nestedEntry.name}: ${errorMessage(error)}`);
          } finally {
            if (nestedZip !== null) nestedZip.close();
          }
        }
        if (hits.size > 0) {
          jars.push({
            jar: name,
            disabled,
            classes_scanned: classesScanned,
            hits: sortedCounts(hits),
            blit_classes: blitClasses,
          });
        }
        if (blitClasses.length > 0) {
          const javap = await runCommand("javap", ["-p", "-c", "-classpath", fullPath, ...blitClasses], {
            maxBuffer: 256 * 1024 * 1024,
          });
          if (!javap.ok) {
            const detail = (javap.stderr.trim().split(/\r?\n/)[0] ?? javap.error ?? "").trim();
            javapErrors.push(`javap failed for ${name}: ${detail.length === 0 ? "unknown error" : detail}`);
          }
          if (javap.stdout.trim().length > 0) {
            for (const call of parseJavapBlitCalls(javap.stdout, name)) allCalls.push(call);
          }
        }
        if (setBlockCandidates.length > 0) {
          const javap = await runCommand("javap", ["-p", "-c", "-classpath", fullPath, ...setBlockCandidates], {
            maxBuffer: 256 * 1024 * 1024,
          });
          if (javap.ok && javap.stdout.trim().length > 0) {
            for (const section of splitJavapClassSections(javap.stdout)) {
              const hasChunk = countJavapInvocations(section.body, "hasChunk");
              const setBlock = countJavapInvocations(section.body, "setBlock");
              if (setBlock > 0 && hasChunk > 0 && hasChunk < 5) {
                observations.push({
                  id: "setblock_with_sparse_haschunk_guards",
                  label: "class calls Level.setBlock with fewer than five hasChunk guards (centre + four cardinals is the chunk-border pattern)",
                  jar: name,
                  disabled,
                  class: section.className,
                  evidence: `javap: ${setBlock} setBlock call site(s), ${hasChunk} hasChunk call site(s) in the class (lead, not a proof of a blocking path)`,
                  remediation:
                    "Before a setBlock neighbour update, guard the centre and the four cardinal neighbours (hasChunk(x-1,z), hasChunk(x+1,z), hasChunk(x,z-1), hasChunk(x,z+1)) and re-queue when one is absent; see ImmersiveSeasonsCardinalMixin in fixes-and-resolutions/patches/frame-budget-compat/.",
                });
              }
            }
          }
        }
      } catch (error) {
        scanErrors.push(`${name}: ${errorMessage(error)}`);
      } finally {
        if (zip !== null) zip.close();
      }
    }
  }

  allCalls.sort(
    (a, b) =>
      compareStrings(a.jar, b.jar) ||
      compareStrings(a.class, b.class) ||
      compareStrings(a.method, b.method) ||
      a.bytecode_offset - b.bytecode_offset,
  );
  const depthCandidates = allCalls.filter((call) => call.uses_depth_bit);
  return {
    tokens: HOOK_TOKEN_DEFS.map((token) => token.id),
    mods_dir_exists: dirExists(modsDir),
    jars_scanned: jarsScanned,
    jars_with_hits: jars.length,
    jars,
    nested_jars_scanned: nestedJarsScanned,
    nested_jars: nestedJars,
    nested_jars_skipped: nestedSkipped,
    gl_blit_calls: allCalls,
    depth_blit_candidates: depthCandidates,
    bytecode_observations: observations.sort(
      (a, b) => compareStrings(a.id, b.id) || compareStrings(a.jar, b.jar) || compareStrings(a.class, b.class),
    ),
    javap_errors: javapErrors.sort(compareStrings),
    scan_errors: scanErrors.sort(compareStrings),
  };
}

// ---------------------------------------------------------------------------
// 6. config/turbofps.json
// ---------------------------------------------------------------------------

function parseTurboFps(instanceDir: string): TurboFpsSummary {
  const relativePath = "config/turbofps.json";
  const text = readTextFileOrNull(path.join(instanceDir, relativePath));
  if (text === null) {
    return { path: relativePath, exists: false, parse_error: null, fields: {}, flags: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch (error) {
    return { path: relativePath, exists: true, parse_error: errorMessage(error), fields: {}, flags: {} };
  }
  if (!isRecord(parsed)) {
    return { path: relativePath, exists: true, parse_error: "top-level JSON value is not an object", fields: {}, flags: {} };
  }
  const flags: Record<string, unknown> = {};
  for (const key of TURBOFPS_FLAG_KEYS) {
    if (key in parsed) flags[key] = parsed[key];
  }
  const sortedFields: Record<string, unknown> = {};
  for (const key of Object.keys(parsed).sort(compareStrings)) sortedFields[key] = parsed[key];
  const sortedFlags: Record<string, unknown> = {};
  for (const key of Object.keys(flags).sort(compareStrings)) sortedFlags[key] = flags[key];
  return {
    path: relativePath,
    exists: true,
    parse_error: null,
    fields: sortedFields,
    flags: sortedFlags,
  };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export async function auditShaders(instanceDir: string, options: ShaderAuditOptions): Promise<ShaderReport> {
  const notes: string[] = [];

  const shaderpacks = parseShaderPacks(instanceDir);
  const packEntryNames = new Set(shaderpacks.entries.map((entry) => entry.name));
  const iris = parseIrisConfig(instanceDir, packEntryNames);
  const optionsSummary = parseOptions(instanceDir);

  const scan = scanLatestLog(options.latest_log_text);
  const segmentResult = buildSegments(scan);
  const glErrors = summarizeGlErrors(scan, segmentResult.errors_by_shader_state);
  const anyErrorsWithShadersDisabled = segmentResult.segments.some(
    (segment) => segment.state === "disabled" && segment.gl_errors > 0,
  );
  const contextResult = findFirstErrorContext(instanceDir, scan);
  const nonQuadFace = summarizeNonQuad(scan);

  const renderHooks = await scanRenderHooks(instanceDir);
  const turbofps = parseTurboFps(instanceDir);

  if (!iris.exists) notes.push("config/iris.properties not found; Iris state unknown.");
  if (iris.exists && iris.mtime_utc === null) notes.push("Could not stat config/iris.properties (mtime unavailable).");
  if (iris.exists && iris.enable_shaders === false) {
    notes.push(`Iris shaders are disabled (enableShaders=false); configured shaderPack is ${iris.shader_pack ?? "none"}.`);
  }
  if (iris.exists && iris.enable_shaders === null) {
    notes.push("config/iris.properties has no parseable enableShaders value.");
  }
  if (iris.exists && iris.shader_pack !== null && iris.configured_pack_present === false) {
    notes.push(`Configured shaderPack ${iris.shader_pack} is not present in shaderpacks/.`);
  }
  if (!shaderpacks.exists) notes.push("shaderpacks/ directory not found.");
  for (const err of shaderpacks.errors) notes.push(`Shaderpacks: ${err}`);
  for (const pack of shaderpacks.packs) {
    for (const err of pack.errors) notes.push(`Shaderpack ${pack.name}: ${err}`);
  }
  if (!optionsSummary.exists) notes.push("options.txt not found.");
  if (!scan.exists) notes.push("logs/latest.log not found.");
  else if (glErrors.total === 0) notes.push("No GL_INVALID_OPERATION lines found in logs/latest.log.");
  if (!renderHooks.mods_dir_exists) notes.push("mods/ directory not found; render-hook inventory empty.");
  if (anyErrorsWithShadersDisabled) {
    notes.push(
      `GL_INVALID_OPERATION errors were logged in segments where shaders were disabled (${glErrors.errors_by_shader_state.disabled} errors).`,
    );
  }
  if (contextResult.context !== null && contextResult.context.source !== "logs/latest.log") {
    notes.push(
      scan.exists
        ? `logs/latest.log has no GL_INVALID_OPERATION lines; first error context taken from ${contextResult.context.source}.`
        : `logs/latest.log missing; first error context taken from ${contextResult.context.source}.`,
    );
  }
  for (const err of contextResult.archive_errors) notes.push(`Archived log scan error: ${err}`);
  if (scan.render_forensics_records === 0) {
    notes.push("No [RENDER_FORENSICS] records found in logs/latest.log (client-side render telemetry not installed).");
  }
  if (!turbofps.exists) notes.push("config/turbofps.json not found.");
  if (turbofps.parse_error !== null) notes.push(`config/turbofps.json parse error: ${turbofps.parse_error}`);
  for (const err of renderHooks.scan_errors) notes.push(`Render-hook scan error: ${err}`);
  for (const err of renderHooks.javap_errors) notes.push(`Render-hook javap error: ${err}`);
  if (renderHooks.nested_jars_skipped.length > 0) {
    notes.push(
      `${renderHooks.nested_jars_skipped.length} nested jar-in-jar archive(s) exceed the ${NESTED_JAR_LIMIT / (1024 * 1024)} MiB nested scan limit and were not scanned (listed in nested_jars_skipped).`,
    );
  }
  const nestedBlit = renderHooks.nested_jars.filter((nested) => nested.blit_classes.length > 0);
  if (nestedBlit.length > 0) {
    notes.push(
      `Nested jar-in-jar classes reference blit tokens (not disassembled; counts only): ${nestedBlit
        .map((nested) => `${nested.jar} [${nested.blit_classes.join(", ")}]`)
        .join("; ")}`,
    );
  }

  return {
    notes: notes.sort(compareStrings),
    iris,
    shaderpacks,
    options: optionsSummary,
    gl_errors: glErrors,
    segments: segmentResult.segments,
    any_errors_with_shaders_disabled: anyErrorsWithShadersDisabled,
    first_error_context: contextResult.context,
    non_quad_face: nonQuadFace,
    render_forensics_records: scan.render_forensics_records,
    render_hooks: renderHooks,
    turbofps,
  };
}

// Exported for deterministic unit checks in downstream tooling.
export const SHADER_AUDITOR_CONSTANTS = {
  context_lines: CONTEXT_LINES,
  nested_jar_limit: NESTED_JAR_LIMIT,
  non_quad_spike_threshold: NON_QUAD_SPIKE_THRESHOLD,
  gl_depth_buffer_bit: GL_DEPTH_BUFFER_BIT,
  gl_color_buffer_bit: GL_COLOR_BUFFER_BIT,
  gl_stencil_buffer_bit: GL_STENCIL_BUFFER_BIT,
} as const;
