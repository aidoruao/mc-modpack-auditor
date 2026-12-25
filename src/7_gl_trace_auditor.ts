import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import path from "node:path";
import { byteLength, dirExists, isRecord, listDirSorted } from "./lib/util.ts";
import { parseLogLine } from "./lib/logline.ts";

/**
 * Stage 7 — GL trace auditor (read-only).
 *
 * Consumes the `[GL_FORENSICS] ` JSON lines written by the companion mod
 * `companion-mod/gl-forensics` (a read-only NeoForge mixin): the first occurrence of each
 * (id, message) OpenGL debug error with the resolved caller mod/frame, a filtered stack and
 * the last render-target mutations recorded before the error. Nothing here mutates the
 * instance; this is observation only and never imports from fixes-and-resolutions/.
 */

export interface GlTraceMutation {
  seq: number | null;
  event: string | null;
  fbo_id: number | null;
  width: number | null;
  height: number | null;
  stencil_enabled: boolean | null;
  depth_format: number | null;
  source_fbo_id: number | null;
  source_stencil_enabled: boolean | null;
  source_depth_format: number | null;
  caller_mod: string | null;
  caller_class: string | null;
  caller_method: string | null;
  caller_line: number | null;
}

export interface GlForensicsTrace {
  id: number | null;
  severity: number | null;
  message: string;
  caller_mod: string | null;
  caller_class: string | null;
  caller_method: string | null;
  caller_line: number | null;
  occurrences: number;
  first_timestamp: string | null;
  last_timestamp: string | null;
  stack: string[];
  recent_fbo_mutations: GlTraceMutation[];
  mutator_mods: string[];
}

export interface GlTraceSource {
  file: string;
  exists: boolean;
  bytes: number;
  lines: number;
}

export interface GlTraceReport {
  notes: string[];
  sources: GlTraceSource[];
  lines_with_prefix: number;
  parsed_records: number;
  malformed_lines: number;
  non_error_records: number;
  traces: GlForensicsTrace[];
  by_caller_mod: Record<string, number>;
  by_mutator_mod: Record<string, number>;
}

export interface GlTraceAuditOptions {
  include_archived: boolean;
  latest_log_text: string | null;
}

const GL_FORENSICS_PREFIX = "[GL_FORENSICS] ";

interface ParsedTraceRecord {
  timestamp: string | null;
  epoch_ms: number | null;
  payload: Record<string, unknown>;
}

interface ScanResult {
  lines: number;
  lines_with_prefix: number;
  parsed_records: number;
  malformed: number;
  non_error_records: number;
  records: ParsedTraceRecord[];
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function toNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toBooleanOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function toMutation(value: unknown): GlTraceMutation | null {
  if (!isRecord(value)) return null;
  return {
    seq: toNumberOrNull(value.seq),
    event: toStringOrNull(value.event),
    fbo_id: toNumberOrNull(value.fbo_id),
    width: toNumberOrNull(value.width),
    height: toNumberOrNull(value.height),
    stencil_enabled: toBooleanOrNull(value.stencil_enabled),
    depth_format: toNumberOrNull(value.depth_format),
    source_fbo_id: toNumberOrNull(value.source_fbo_id),
    source_stencil_enabled: toBooleanOrNull(value.source_stencil_enabled),
    source_depth_format: toNumberOrNull(value.source_depth_format),
    caller_mod: toStringOrNull(value.caller_mod),
    caller_class: toStringOrNull(value.caller_class),
    caller_method: toStringOrNull(value.caller_method),
    caller_line: toNumberOrNull(value.caller_line),
  };
}

function scanGlTraceText(text: string): ScanResult {
  const out: ScanResult = {
    lines: 0,
    lines_with_prefix: 0,
    parsed_records: 0,
    malformed: 0,
    non_error_records: 0,
    records: [],
  };
  const rawLines = text.split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
  out.lines = rawLines.length;

  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = (rawLines[i] ?? "").replace(/\r$/, "");
    const idx = rawLine.indexOf(GL_FORENSICS_PREFIX);
    if (idx < 0) continue;
    out.lines_with_prefix += 1;
    const payloadText = rawLine.slice(idx + GL_FORENSICS_PREFIX.length).trim();
    if (payloadText.length === 0) {
      out.malformed += 1;
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch {
      out.malformed += 1;
      continue;
    }
    if (!isRecord(parsed) || typeof parsed.event !== "string") {
      out.malformed += 1;
      continue;
    }
    if (parsed.event !== "GL_ERROR_TRACE") {
      out.non_error_records += 1;
      continue;
    }
    const logLine = parseLogLine(rawLine, i + 1);
    out.parsed_records += 1;
    out.records.push({ timestamp: logLine.timestamp, epoch_ms: logLine.epoch_ms, payload: parsed });
  }
  return out;
}

function sortedCounts(counts: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of [...counts.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    out[key] = counts.get(key) ?? 0;
  }
  return out;
}

interface TraceAccumulator {
  id: number | null;
  severity: number | null;
  message: string;
  caller_mod: string | null;
  caller_class: string | null;
  caller_method: string | null;
  caller_line: number | null;
  occurrences: number;
  first_timestamp: string | null;
  first_epoch: number | null;
  last_timestamp: string | null;
  last_epoch: number | null;
  stack: string[];
  recent_fbo_mutations: GlTraceMutation[];
  mutator_mods: Set<string>;
}

export function auditGlTrace(instanceDir: string, options: GlTraceAuditOptions): GlTraceReport {
  const notes: string[] = [];
  const sources: GlTraceSource[] = [];
  let linesWithPrefix = 0;
  let parsedRecords = 0;
  let malformed = 0;
  let nonErrorRecords = 0;
  const allRecords: ParsedTraceRecord[] = [];

  if (options.latest_log_text !== null) {
    const scan = scanGlTraceText(options.latest_log_text);
    sources.push({
      file: "logs/latest.log",
      exists: true,
      bytes: byteLength(options.latest_log_text),
      lines: scan.lines,
    });
    linesWithPrefix += scan.lines_with_prefix;
    parsedRecords += scan.parsed_records;
    malformed += scan.malformed;
    nonErrorRecords += scan.non_error_records;
    for (const record of scan.records) allRecords.push(record);
  } else {
    sources.push({ file: "logs/latest.log", exists: false, bytes: 0, lines: 0 });
    notes.push("logs/latest.log not found.");
  }

  if (options.include_archived) {
    const logsDir = path.join(instanceDir, "logs");
    if (dirExists(logsDir)) {
      for (const name of listDirSorted(logsDir)) {
        if (!name.endsWith(".log.gz")) continue;
        const fullPath = path.join(logsDir, name);
        try {
          const text = gunzipSync(readFileSync(fullPath)).toString("utf8");
          const scan = scanGlTraceText(text);
          sources.push({ file: `logs/${name}`, exists: true, bytes: byteLength(text), lines: scan.lines });
          linesWithPrefix += scan.lines_with_prefix;
          parsedRecords += scan.parsed_records;
          malformed += scan.malformed;
          nonErrorRecords += scan.non_error_records;
          for (const record of scan.records) allRecords.push(record);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          notes.push(`could not read logs/${name}: ${message}`);
        }
      }
    }
  }

  // Also surface the companion jar's presence as a note when no records exist at all.
  if (parsedRecords === 0 && linesWithPrefix === 0) {
    const modsDir = path.join(instanceDir, "mods");
    const modsPresent = dirExists(modsDir)
      ? listDirSorted(modsDir).some((n) => /gl-forensics.*\.jar$/i.test(n))
      : false;
    notes.push(
      modsPresent
        ? "gl-forensics jar present in mods/ but no [GL_FORENSICS] records in the scanned logs (no GL errors observed, or the jar did not load)."
        : "No [GL_FORENSICS] records found (companion mod gl-forensics is not installed; see companion-mod/gl-forensics/).",
    );
  }
  if (malformed > 0) notes.push(`${malformed} malformed [GL_FORENSICS] line(s) ignored.`);
  if (nonErrorRecords > 0) notes.push(`${nonErrorRecords} [GL_FORENSICS] record(s) with a non-GL_ERROR_TRACE event ignored.`);

  const groups = new Map<string, TraceAccumulator>();
  for (const record of allRecords) {
    const payload = record.payload;
    const id = toNumberOrNull(payload.id);
    const severity = toNumberOrNull(payload.severity);
    const message = toStringOrNull(payload.message) ?? "";
    const callerMod = toStringOrNull(payload.caller_mod);
    const callerClass = toStringOrNull(payload.caller_class);
    const callerMethod = toStringOrNull(payload.caller_method);
    const callerLine = toNumberOrNull(payload.caller_line);
    const key = JSON.stringify([id, message, callerMod]);

    let acc = groups.get(key);
    if (acc === undefined) {
      const stack: string[] = [];
      if (Array.isArray(payload.stack)) {
        for (const item of payload.stack) {
          if (typeof item === "string") stack.push(item);
        }
      }
      const mutations: GlTraceMutation[] = [];
      if (Array.isArray(payload.recent_fbo_mutations)) {
        for (const item of payload.recent_fbo_mutations) {
          const mutation = toMutation(item);
          if (mutation !== null) mutations.push(mutation);
        }
      }
      acc = {
        id,
        severity,
        message,
        caller_mod: callerMod,
        caller_class: callerClass,
        caller_method: callerMethod,
        caller_line: callerLine,
        occurrences: 0,
        first_timestamp: record.timestamp,
        first_epoch: record.epoch_ms,
        last_timestamp: record.timestamp,
        last_epoch: record.epoch_ms,
        stack,
        recent_fbo_mutations: mutations,
        mutator_mods: new Set<string>(),
      };
      groups.set(key, acc);
    }
    acc.occurrences += 1;
    if (record.epoch_ms !== null) {
      if (acc.first_epoch === null || record.epoch_ms < acc.first_epoch) {
        acc.first_epoch = record.epoch_ms;
        acc.first_timestamp = record.timestamp;
      }
      if (acc.last_epoch === null || record.epoch_ms >= acc.last_epoch) {
        acc.last_epoch = record.epoch_ms;
        acc.last_timestamp = record.timestamp;
      }
    }
    if (Array.isArray(payload.recent_fbo_mutations)) {
      for (const item of payload.recent_fbo_mutations) {
        const mutation = toMutation(item);
        if (mutation !== null && mutation.caller_mod !== null) acc.mutator_mods.add(mutation.caller_mod);
      }
    }
  }

  const traces: GlForensicsTrace[] = [];
  for (const acc of groups.values()) {
    traces.push({
      id: acc.id,
      severity: acc.severity,
      message: acc.message,
      caller_mod: acc.caller_mod,
      caller_class: acc.caller_class,
      caller_method: acc.caller_method,
      caller_line: acc.caller_line,
      occurrences: acc.occurrences,
      first_timestamp: acc.first_timestamp,
      last_timestamp: acc.last_timestamp,
      stack: acc.stack,
      recent_fbo_mutations: acc.recent_fbo_mutations,
      mutator_mods: [...acc.mutator_mods].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    });
  }
  traces.sort((a, b) => {
    if (b.occurrences !== a.occurrences) return b.occurrences - a.occurrences;
    const aid = a.id ?? -1;
    const bid = b.id ?? -1;
    if (aid !== bid) return aid - bid;
    if (a.message !== b.message) return a.message < b.message ? -1 : 1;
    const am = a.caller_mod ?? "";
    const bm = b.caller_mod ?? "";
    return am < bm ? -1 : am > bm ? 1 : 0;
  });

  const byCaller = new Map<string, number>();
  const byMutator = new Map<string, number>();
  for (const trace of traces) {
    const callerKey = trace.caller_mod ?? "unknown";
    byCaller.set(callerKey, (byCaller.get(callerKey) ?? 0) + trace.occurrences);
    for (const mod of trace.mutator_mods) {
      byMutator.set(mod, (byMutator.get(mod) ?? 0) + trace.occurrences);
    }
  }

  return {
    notes: notes.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    sources,
    lines_with_prefix: linesWithPrefix,
    parsed_records: parsedRecords,
    malformed_lines: malformed,
    non_error_records: nonErrorRecords,
    traces,
    by_caller_mod: sortedCounts(byCaller),
    by_mutator_mod: sortedCounts(byMutator),
  };
}

// Kept for callers that only need the raw text scanner (tests / tooling).
export function scanGlTraceForTest(text: string): ScanResult {
  return scanGlTraceText(text);
}
