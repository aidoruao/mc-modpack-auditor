import path from "node:path";
import { byteLength, dirExists, listDirSorted, readTextFileOrNull } from "./lib/util.ts";
import { parseLogText, type ParsedLogLine } from "./lib/logline.ts";
import type { KnownPatterns, LogSpamRule } from "./lib/rules.ts";
import type { LoadedTextFile } from "./lib/instance.ts";

export interface SpamSummary {
  id: string;
  label: string;
  match: string;
  count: number;
  first_line: number;
  last_line: number;
  first_timestamp: string | null;
  last_timestamp: string | null;
  sample_message: string;
  distinct_variants: number;
}

export interface ConflictSide {
  mixin_config: string;
  mixin_class: string;
  mod_id: string;
  annotation: string;
  handler: string | null;
  priority: number;
}

export interface PrecedingConflict {
  line: number;
  timestamp: string | null;
  annotation: string;
  skipped: ConflictSide;
  winner: ConflictSide;
}

export interface InjectionFailure {
  injector_kind: string | null;
  handler: string;
  handler_method: string;
  handler_descriptor: string;
  mixin_config: string;
  mixin_class: string;
  mod_id: string;
  succeeded: number;
  required: number;
  targets_scanned: number;
  tail: string;
}

export interface RootCause {
  kind: string;
  line: number;
  timestamp: string | null;
  outer_exception: string;
  outer_message: string;
  inner_exception: string | null;
  inner_message: string | null;
  injection_failure: InjectionFailure | null;
  preceding_conflict: PrecedingConflict | null;
  trigger_mod_id: string | null;
  trigger_class: string | null;
  trigger_message: string | null;
  stack_frames: string[];
  downstream: {
    no_class_def_found_lines: number;
    failed_mod_ids: string[];
    mod_construction_errors: number | null;
  };
}

export interface CrashReportInfo {
  file: string;
  bytes: number;
  has_mixin_transformer_error: boolean;
  has_injection_error: boolean;
  has_no_class_def_found: boolean;
}

export interface LagSummary {
  count: number;
  worst: {
    line: number;
    timestamp: string | null;
    ms_behind: number;
    ticks_behind: number;
  } | null;
}

export interface LogSanitizerSummary {
  source: {
    file: string;
    exists: boolean;
    bytes: number;
    lines: number;
  };
  totals: {
    lines: number;
    bytes: number;
    spam_lines: number;
    spam_bytes: number;
    clean_lines: number;
    clean_bytes: number;
    patterns_matched: number;
  };
  spam: SpamSummary[];
  lag: LagSummary;
  root_cause: RootCause | null;
  crash_reports: {
    directory: string;
    file_count: number;
    recent: CrashReportInfo[];
  };
}

interface SpamAccumulator {
  rule: LogSpamRule;
  count: number;
  first_line: number;
  last_line: number;
  first_timestamp: string | null;
  last_timestamp: string | null;
  sample_message: string;
  variants: Set<string>;
  bytes: number;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

function classifySpam(lines: ParsedLogLine[], rules: LogSpamRule[]): { spam: SpamSummary[]; spamLines: number; spamBytes: number } {
  const accumulators = new Map<string, SpamAccumulator>();
  let spamLines = 0;
  let spamBytes = 0;

  for (const line of lines) {
    const matched = rules.find((rule) => line.raw.includes(rule.match));
    if (matched === undefined) continue;
    spamLines += 1;
    const bytes = line.bytes_with_newline;
    spamBytes += bytes;
    let acc = accumulators.get(matched.id);
    if (acc === undefined) {
      acc = {
        rule: matched,
        count: 0,
        first_line: line.line,
        last_line: line.line,
        first_timestamp: line.timestamp,
        last_timestamp: line.timestamp,
        sample_message: truncate(line.message, 240),
        variants: new Set<string>(),
        bytes: 0,
      };
      accumulators.set(matched.id, acc);
    }
    acc.count += 1;
    acc.last_line = line.line;
    if (acc.first_timestamp === null && line.timestamp !== null) acc.first_timestamp = line.timestamp;
    if (line.timestamp !== null) acc.last_timestamp = line.timestamp;
    acc.bytes += bytes;
    acc.variants.add(truncate(line.message, 240));
  }

  const spam: SpamSummary[] = [...accumulators.values()]
    .map((acc) => ({
      id: acc.rule.id,
      label: acc.rule.label,
      match: acc.rule.match,
      count: acc.count,
      first_line: acc.first_line,
      last_line: acc.last_line,
      first_timestamp: acc.first_timestamp,
      last_timestamp: acc.last_timestamp,
      sample_message: acc.sample_message,
      distinct_variants: acc.variants.size,
    }))
    .sort((a, b) => (b.count - a.count !== 0 ? b.count - a.count : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return { spam, spamLines, spamBytes };
}

function parseConflictSide(mixinPart: string, modPart: string, priority: number): ConflictSide {
  const colon = mixinPart.indexOf(":");
  const mixinConfig = colon >= 0 ? mixinPart.slice(0, colon) : mixinPart;
  const mixinClass = colon >= 0 ? mixinPart.slice(colon + 1) : "";

  const arrow = modPart.indexOf("->");
  const modId = arrow >= 0 ? modPart.slice(0, arrow) : modPart;
  let annotation = "";
  let handler: string | null = null;
  if (arrow >= 0) {
    const rest = modPart.slice(arrow + 2);
    const doubleColon = rest.indexOf("::");
    if (doubleColon >= 0) {
      annotation = rest.slice(0, doubleColon).replace(/^@/, "");
      handler = rest.slice(doubleColon + 2);
    } else {
      annotation = rest.replace(/^@/, "");
    }
  }
  return { mixin_config: mixinConfig, mixin_class: mixinClass, mod_id: modId, annotation, handler, priority };
}

export function parseConflictMessage(message: string): Omit<PrecedingConflict, "line" | "timestamp"> | null {
  const re =
    /^@?([A-Za-z0-9_.$]+) conflict\. Skipping (.+?) from mod (.+?) with priority (-?\d+), already redirected by (.+?) from mod (.+?) with priority (-?\d+)/;
  const match = re.exec(message);
  if (match === null) return null;
  const annotation = match[1] ?? "";
  const skippedMixin = match[2] ?? "";
  const skippedMod = match[3] ?? "";
  const skippedPriority = Number(match[4] ?? "0");
  const winnerMixin = match[5] ?? "";
  const winnerMod = match[6] ?? "";
  const winnerPriority = Number(match[7] ?? "0");
  return {
    annotation: annotation.replace(/^@/, ""),
    skipped: parseConflictSide(skippedMixin, skippedMod, skippedPriority),
    winner: parseConflictSide(winnerMixin, winnerMod, winnerPriority),
  };
}

export function parseInjectionFailure(message: string): InjectionFailure | null {
  const re =
    /Critical injection failure: (.+?) method (\S+) in ([^\s:]+):(\S+) from mod (\S+) failed injection check, \((\d+)\/(\d+)\) succeeded\. Scanned (\d+) target\(s\)\.(.*)$/;
  const match = re.exec(message);
  if (match === null) return null;
  const kind = (match[1] ?? "").trim();
  const handler = match[2] ?? "";
  const mixinConfig = match[3] ?? "";
  const mixinClass = match[4] ?? "";
  const modId = match[5] ?? "";
  const succeeded = Number(match[6] ?? "0");
  const required = Number(match[7] ?? "0");
  const targetsScanned = Number(match[8] ?? "0");
  const tail = (match[9] ?? "").trim();

  const paren = handler.indexOf("(");
  const handlerMethod = paren >= 0 ? handler.slice(0, paren) : handler;
  const handlerDescriptor = paren >= 0 ? handler.slice(paren) : "";

  return {
    injector_kind: kind.length > 0 ? kind : null,
    handler,
    handler_method: handlerMethod,
    handler_descriptor: handlerDescriptor,
    mixin_config: mixinConfig,
    mixin_class: mixinClass,
    mod_id: modId,
    succeeded,
    required,
    targets_scanned: targetsScanned,
    tail,
  };
}

function findRootCause(lines: ParsedLogLine[], signals: KnownPatterns["log_signals"]): RootCause | null {
  let startIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) continue;
    if (line.message.includes(signals.mixin_transformer_error) || line.message.includes(signals.injection_error)) {
      startIndex = i;
      break;
    }
  }
  if (startIndex < 0) return null;

  const startLine = lines[startIndex];
  if (startLine === undefined) return null;

  // The exception block ends at the next timestamped log record (or a blank line).
  let endIndex = startIndex;
  for (let i = startIndex + 1; i < lines.length && i < startIndex + 600; i += 1) {
    const line = lines[i];
    if (line === undefined) break;
    if (line.thread !== null || line.raw.startsWith("[")) break;
    if (line.raw.trim() === "") break;
    endIndex = i;
  }
  const block = lines.slice(startIndex, endIndex + 1);

  interface ExceptionHeader {
    cls: string;
    message: string;
    causedBy: boolean;
  }
  const headers: ExceptionHeader[] = [];
  for (const line of block) {
    const trimmed = line.raw.trim();
    const match = /^(Caused by: )?([A-Za-z_$][\w.$]*(?:Error|Exception|Throwable))(?::\s?(.*))?$/.exec(trimmed);
    if (match === null) continue;
    headers.push({
      cls: match[2] ?? "",
      message: match[3] ?? "",
      causedBy: match[1] !== undefined,
    });
  }

  const outerHeader = headers.find((h) => !h.causedBy) ?? headers[0];
  const outerException = outerHeader?.cls ?? startLine.message;
  const outerMessage = outerHeader?.message ?? "";
  const injectionHeader = headers.find((h) => h.causedBy && h.cls.endsWith("InjectionError"));
  const fallbackInner = headers.find((h) => h.causedBy);
  const innerHeader =
    injectionHeader ?? (outerException.endsWith("InjectionError") ? outerHeader : fallbackInner) ?? null;
  const innerException = innerHeader?.cls ?? null;
  const innerMessage = innerHeader?.message ?? null;

  const injectionFailure = innerMessage !== null ? parseInjectionFailure(innerMessage) : null;

  let precedingConflict: PrecedingConflict | null = null;
  for (let i = startIndex - 1; i >= Math.max(0, startIndex - 80); i -= 1) {
    const line = lines[i];
    if (line === undefined) continue;
    if (!line.message.includes(signals.mixin_conflict)) continue;
    const parsed = parseConflictMessage(line.message);
    if (parsed !== null) {
      precedingConflict = { line: line.line, timestamp: line.timestamp, ...parsed };
      break;
    }
  }

  let triggerModId: string | null = null;
  let triggerClass: string | null = null;
  let triggerMessage: string | null = null;
  for (let i = startIndex - 1; i >= Math.max(0, startIndex - 15); i -= 1) {
    const line = lines[i];
    if (line === undefined) continue;
    const isCreate = line.message.includes(signals.failed_create_mod_instance);
    const isSubscribe = line.message.includes(signals.failed_auto_subscribers);
    if (!isCreate && !isSubscribe) continue;
    triggerMessage = line.message;
    const modIdMatch = /ModID:\s*([^,\s]+)/.exec(line.message);
    triggerModId = modIdMatch?.[1] ?? null;
    const classMatch = /class\s+(\S+)/.exec(line.message);
    triggerClass = classMatch?.[1] ?? null;
    break;
  }

  const stackFrames: string[] = [];
  for (const line of block) {
    const trimmed = line.raw.trim();
    if (!trimmed.startsWith("at ")) continue;
    stackFrames.push(truncate(trimmed.replace(/^at\s+/, ""), 300));
    if (stackFrames.length >= 8) break;
  }

  let noClassDefLines = 0;
  const failedModIds = new Set<string>();
  let modConstructionErrors: number | null = null;
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) continue;
    if (line.message.includes(signals.no_class_def_found)) noClassDefLines += 1;
    if (line.message.includes(signals.failed_create_mod_instance) || line.message.includes(signals.failed_auto_subscribers)) {
      const modIdMatch = /ModID:\s*([^,\s]+)/.exec(line.message);
      if (modIdMatch?.[1] !== undefined) failedModIds.add(modIdMatch[1]);
    }
    if (line.message.includes(signals.failed_mod_construction)) {
      const countMatch = /(\d+)\s+errors?\s+found/.exec(line.message);
      if (countMatch?.[1] !== undefined) modConstructionErrors = Number(countMatch[1]);
    }
  }

  const kind = outerException.includes(".")
    ? (outerException.split(".").pop() ?? outerException)
    : outerException;

  return {
    kind,
    line: startLine.line,
    timestamp: startLine.timestamp,
    outer_exception: outerException,
    outer_message: outerMessage,
    inner_exception: innerException,
    inner_message: innerMessage,
    injection_failure: injectionFailure,
    preceding_conflict: precedingConflict,
    trigger_mod_id: triggerModId,
    trigger_class: triggerClass,
    trigger_message: triggerMessage,
    stack_frames: stackFrames,
    downstream: {
      no_class_def_found_lines: noClassDefLines,
      failed_mod_ids: [...failedModIds].sort(),
      mod_construction_errors: modConstructionErrors,
    },
  };
}

function parseLag(lines: ParsedLogLine[], cantKeepUpSignal: string): LagSummary {
  let count = 0;
  let worst: LagSummary["worst"] = null;
  for (const line of lines) {
    if (!line.message.includes(cantKeepUpSignal)) continue;
    count += 1;
    const match = /Running (\d+)ms or (\d+) ticks behind/.exec(line.message);
    if (match === null) continue;
    const ms = Number(match[1] ?? "0");
    const ticks = Number(match[2] ?? "0");
    if (worst === null || ms > worst.ms_behind) {
      worst = { line: line.line, timestamp: line.timestamp, ms_behind: ms, ticks_behind: ticks };
    }
  }
  return { count, worst };
}

function summarizeCrashReports(instanceDir: string, signals: KnownPatterns["log_signals"]): LogSanitizerSummary["crash_reports"] {
  const rel = "crash-reports";
  const dir = path.join(instanceDir, rel);
  const files = dirExists(dir) ? listDirSorted(dir).filter((name) => name.endsWith(".txt") || name.endsWith(".log")) : [];
  const recentNames = files.slice(Math.max(0, files.length - 5));
  const recent: CrashReportInfo[] = [];
  for (const file of recentNames) {
    const text = readTextFileOrNull(path.join(dir, file));
    if (text === null) continue;
    recent.push({
      file,
      bytes: byteLength(text),
      has_mixin_transformer_error: text.includes(signals.mixin_transformer_error),
      has_injection_error: text.includes(signals.injection_error),
      has_no_class_def_found: text.includes(signals.no_class_def_found),
    });
  }
  return { directory: rel, file_count: files.length, recent };
}

export function auditLogSanitizer(
  instanceDir: string,
  rules: KnownPatterns,
  latestLog: LoadedTextFile,
): LogSanitizerSummary {
  if (!latestLog.exists) {
    return {
      source: { file: latestLog.relative_path, exists: false, bytes: 0, lines: 0 },
      totals: { lines: 0, bytes: 0, spam_lines: 0, spam_bytes: 0, clean_lines: 0, clean_bytes: 0, patterns_matched: 0 },
      spam: [],
      lag: { count: 0, worst: null },
      root_cause: null,
      crash_reports: summarizeCrashReports(instanceDir, rules.log_signals),
    };
  }

  const lines = parseLogText(latestLog.text);
  const { spam, spamLines, spamBytes } = classifySpam(lines, rules.log_spam);
  const rootCause = findRootCause(lines, rules.log_signals);
  const lag = parseLag(lines, rules.log_signals.cant_keep_up);
  const totalBytes = latestLog.bytes;

  return {
    source: {
      file: latestLog.relative_path,
      exists: true,
      bytes: latestLog.bytes,
      lines: latestLog.lines,
    },
    totals: {
      lines: latestLog.lines,
      bytes: totalBytes,
      spam_lines: spamLines,
      spam_bytes: spamBytes,
      clean_lines: Math.max(0, latestLog.lines - spamLines),
      clean_bytes: Math.max(0, totalBytes - spamBytes),
      patterns_matched: spam.length,
    },
    spam,
    lag,
    root_cause: rootCause,
    crash_reports: summarizeCrashReports(instanceDir, rules.log_signals),
  };
}
