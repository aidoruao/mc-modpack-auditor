import { openSync, readSync, closeSync } from "node:fs";
import path from "node:path";
import { byteLength, dirExists, fileExists, isRecord, listDirSorted, readTextFileOrNull } from "./lib/util.ts";
import type { KnownPatterns, ProfilerSuspect } from "./lib/rules.ts";
import { readSparkProfileFile, summarizeSparkProfiles } from "./lib/spark_proto.ts";
import type { SparkProfileInput, SparkProfileSummary } from "./lib/spark_proto.ts";

export interface JvmCheck {
  id: string;
  label: string;
  status: "pass" | "fail" | "warn" | "unknown" | "info";
  detail: string;
}

export interface LaunchRecord {
  timestamp: string;
  jvm_args: string;
}

export interface ProfilerTopNode {
  node: string;
  time: number | null;
  path: string;
}

export interface ProfilerFinding {
  suspect_id: string;
  label: string;
  remediation?: string;
  matches: number;
  total_time: number | null;
  top_nodes: ProfilerTopNode[];
}

export interface SparkAuditorSummary {
  jvm: {
    sources: Array<{ file: string; exists: boolean; bytes: number; lines: number }>;
    launches_total: number;
    latest_launch: LaunchRecord | null;
    last_nonempty_args_launch: LaunchRecord | null;
    instance_override: {
      java_args_override: string | null;
      is_memory_override: boolean | null;
      allocated_memory_mb: number | null;
      memory_allocated_type: number | null;
    } | null;
    effective: {
      source: string;
      jvm_args: string;
    } | null;
    checks: JvmCheck[];
  };
  profiler: {
    files_scanned: number;
    files: string[];
    nodes_scanned: number;
    findings: ProfilerFinding[];
    notes: string[];
    skipped_reason: string | null;
  };
  /** Native `.sparkprofile` (protobuf SamplerData) summary; see src/lib/spark_proto.ts. */
  spark_profile_summary: SparkProfileSummary;
}

interface ProfileNodeInfo {
  label: string;
  time: number | null;
  path: string;
}

function parseInstanceAuditLaunches(text: string): LaunchRecord[] {
  const out: LaunchRecord[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const match = /^(\S+) - Launch attempted with[^;]*; JVM args:\s?(.*)$/.exec(line);
    if (match === null) continue;
    out.push({ timestamp: match[1] ?? "", jvm_args: (match[2] ?? "").trim() });
  }
  return out;
}

function parseInstanceOverride(text: string): SparkAuditorSummary["jvm"]["instance_override"] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const javaArgsOverride = typeof parsed.javaArgsOverride === "string" ? parsed.javaArgsOverride : null;
  const isMemoryOverride = typeof parsed.isMemoryOverride === "boolean" ? parsed.isMemoryOverride : null;
  const allocatedMemory = typeof parsed.allocatedMemory === "number" ? parsed.allocatedMemory : null;
  const memoryAllocatedType = typeof parsed.memoryAllocatedType === "number" ? parsed.memoryAllocatedType : null;
  return {
    java_args_override: javaArgsOverride,
    is_memory_override: isMemoryOverride,
    allocated_memory_mb: allocatedMemory,
    memory_allocated_type: memoryAllocatedType,
  };
}

function flagTokens(args: string): string[] {
  return args
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

function isSparkProfileName(filePath: string): boolean {
  return /\.sparkprofile$/i.test(filePath);
}

/** First non-whitespace byte is `{` or `[` -> JSON export; anything else -> native protobuf. */
function sniffJson(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const head = Buffer.alloc(16);
    const read = readSync(fd, head, 0, head.length, 0);
    for (let i = 0; i < read; i += 1) {
      const ch = head[i] ?? 0;
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d || ch === 0xef || ch === 0xbb || ch === 0xbf) continue;
      return ch === 0x7b || ch === 0x5b;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // closing a read-only fd cannot fail in a way that matters here
      }
    }
  }
}

interface ProfileCandidates {
  json: string[];
  native: string[];
}

function collectProfileFiles(
  instanceDir: string,
  rules: KnownPatterns,
  extraPaths: string[],
  discover: boolean,
  notes: string[],
): ProfileCandidates {
  const json = new Set<string>();
  const native = new Set<string>();
  const matchers = rules.profiler.filename_patterns.map(globToRegExp);
  if (discover) {
    for (const relDir of rules.profiler.search_dirs) {
      const dir = path.join(instanceDir, relDir);
      if (!dirExists(dir)) continue;
      for (const name of listDirSorted(dir)) {
        const full = path.join(dir, name);
        if (!fileExists(full)) continue;
        if (isSparkProfileName(name)) native.add(full);
        else if (matchers.some((re) => re.test(name))) json.add(full);
      }
    }
  }
  for (const extra of extraPaths) {
    const resolved = path.resolve(extra);
    if (!fileExists(resolved)) {
      notes.push(`--profile path not found (ignored): ${extra}`);
      continue;
    }
    if (isSparkProfileName(resolved)) native.add(resolved);
    else if (/\.json$/i.test(resolved)) json.add(resolved);
    else if (sniffJson(resolved)) json.add(resolved);
    else native.add(resolved);
  }
  return { json: [...json].sort(), native: [...native].sort() };
}

function displayProfileName(instanceDir: string, file: string): string {
  const rel = path.relative(instanceDir, file);
  return rel.startsWith("..") || path.isAbsolute(rel) ? path.basename(file) : rel;
}

function walkProfileNodes(value: unknown, currentPath: string, nodes: ProfileNodeInfo[], counter: { count: number }, depth: number): void {
  if (depth > 200) return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      walkProfileNodes(value[i], `${currentPath}[${i}]`, nodes, counter, depth + 1);
    }
    return;
  }
  if (!isRecord(value)) return;

  counter.count += 1;
  const className = typeof value.className === "string" ? value.className : undefined;
  const methodName = typeof value.methodName === "string" ? value.methodName : undefined;
  const plainName = typeof value.name === "string" ? value.name : undefined;
  let label: string | null = null;
  if (className !== undefined && methodName !== undefined) label = `${className}.${methodName}`;
  else if (className !== undefined) label = className;
  else if (methodName !== undefined) label = methodName;
  else if (plainName !== undefined) label = plainName;

  let time: number | null = null;
  for (const key of ["totalTime", "time", "total_time", "selfTime"]) {
    const v = value[key];
    if (typeof v === "number" && Number.isFinite(v)) {
      time = v;
      break;
    }
  }
  if (time === null && Array.isArray(value.times)) {
    const first = value.times[0];
    if (typeof first === "number" && Number.isFinite(first)) time = first;
  }

  if (label !== null && label.length > 0) {
    nodes.push({ label, time, path: currentPath });
  }

  for (const key of Object.keys(value).sort()) {
    walkProfileNodes(value[key], `${currentPath}.${key}`, nodes, counter, depth + 1);
  }
}

function scanProfileFile(
  filePath: string,
  displayName: string,
  rules: KnownPatterns,
  notes: string[],
): { findings: ProfilerFinding[]; nodesScanned: number } {
  const text = readTextFileOrNull(filePath);
  if (text === null) {
    notes.push(`could not read profile ${displayName}`);
    return { findings: [], nodesScanned: 0 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notes.push(`could not parse profile JSON ${displayName}: ${message}`);
    return { findings: [], nodesScanned: 0 };
  }

  const nodes: ProfileNodeInfo[] = [];
  const counter = { count: 0 };
  walkProfileNodes(parsed, "$", nodes, counter, 0);

  const findings: ProfilerFinding[] = [];
  for (const suspect of rules.profiler.suspects) {
    const matched = nodes.filter((node) => matchesSuspect(node.label, suspect));
    if (matched.length === 0) continue;
    let totalTime: number | null = null;
    for (const node of matched) {
      if (node.time === null) continue;
      totalTime = (totalTime ?? 0) + node.time;
    }
    const top = [...matched]
      .sort((a, b) => {
        const at = a.time ?? -1;
        const bt = b.time ?? -1;
        if (bt !== at) return bt - at;
        return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
      })
      .slice(0, 5)
      .map((node) => ({ node: node.label, time: node.time, path: node.path }));
    findings.push({
      suspect_id: suspect.id,
      label: suspect.label,
      ...(suspect.remediation === undefined ? {} : { remediation: suspect.remediation }),
      matches: matched.length,
      total_time: totalTime,
      top_nodes: top,
    });
  }
  return { findings, nodesScanned: counter.count };
}

function matchesSuspect(label: string, suspect: ProfilerSuspect): boolean {
  return suspect.patterns.some((pattern) => label.includes(pattern));
}

export function auditSpark(
  instanceDir: string,
  rules: KnownPatterns,
  options: { profilePaths: string[] } = { profilePaths: [] },
): SparkAuditorSummary {
  const auditRel = "logs/instance_audit.txt";
  const auditText = readTextFileOrNull(path.join(instanceDir, auditRel));
  const launches = auditText === null ? [] : parseInstanceAuditLaunches(auditText);
  const latestLaunch = launches.length > 0 ? (launches[launches.length - 1] ?? null) : null;
  const lastNonEmpty = [...launches].reverse().find((launch) => launch.jvm_args.length > 0) ?? null;

  const instanceJsonRel = "minecraftinstance.json";
  const instanceJson = readTextFileOrNull(path.join(instanceDir, instanceJsonRel));
  const override = instanceJson === null ? null : parseInstanceOverride(instanceJson);

  let effective: SparkAuditorSummary["jvm"]["effective"] = null;
  const overrideArgs = override?.java_args_override?.trim() ?? "";
  if (overrideArgs.length > 0) {
    effective = { source: `${instanceJsonRel} javaArgsOverride`, jvm_args: overrideArgs };
  } else if (latestLaunch !== null) {
    effective = { source: `${auditRel} latest launch (${latestLaunch.timestamp})`, jvm_args: latestLaunch.jvm_args };
  }

  const checks: JvmCheck[] = [];
  for (const pair of rules.jvm.required_pairs) {
    const label = `Required JVM flags present (${pair.join(" ")})`;
    if (effective === null) {
      checks.push({
        id: "zgc_generational",
        label,
        status: "unknown",
        detail: "No JVM argument evidence found (no instance_audit.txt launches and no minecraftinstance.json javaArgsOverride).",
      });
      continue;
    }
    const tokens = flagTokens(effective.jvm_args);
    const missing = pair.filter((flag) => !tokens.includes(flag));
    if (missing.length === 0) {
      checks.push({
        id: "zgc_generational",
        label,
        status: "pass",
        detail: `Effective JVM args from ${effective.source}: "${effective.jvm_args}" include every required flag.`,
      });
    } else {
      const history =
        lastNonEmpty !== null && lastNonEmpty.jvm_args !== effective.jvm_args
          ? ` Historical note: last launch with explicit JVM args was ${lastNonEmpty.timestamp} = "${lastNonEmpty.jvm_args}".`
          : "";
      checks.push({
        id: "zgc_generational",
        label,
        status: "fail",
        detail: `Effective JVM args from ${effective.source}: "${effective.jvm_args}" are missing ${missing.join(", ")}.${history}`,
      });
    }
  }

  if (override !== null) {
    const xmxToken = effective === null ? null : (flagTokens(effective.jvm_args).find((t) => t.startsWith("-Xmx")) ?? null);
    const heapDetailParts: string[] = [];
    heapDetailParts.push(
      `minecraftinstance.json: isMemoryOverride=${String(override.is_memory_override)}, allocatedMemory=${String(override.allocated_memory_mb)} MB, memoryAllocatedType=${String(override.memory_allocated_type)}, javaArgsOverride=${override.java_args_override === null ? "null" : JSON.stringify(override.java_args_override)}.`,
    );
    if (xmxToken !== null) heapDetailParts.push(`Effective JVM args contain ${xmxToken}.`);
    else heapDetailParts.push("Effective JVM args contain no -Xmx token.");
    const heapOk =
      override.allocated_memory_mb !== null && override.allocated_memory_mb >= 1024 && override.allocated_memory_mb <= 65536;
    checks.push({
      id: "heap_sizing",
      label: "Heap sizing evidence",
      status: heapOk ? "pass" : "warn",
      detail: heapDetailParts.join(" "),
    });
  } else {
    checks.push({
      id: "heap_sizing",
      label: "Heap sizing evidence",
      status: "unknown",
      detail: `${instanceJsonRel} not found or unreadable; heap sizing could not be audited.`,
    });
  }

  // Explicit --profile paths replace auto-discovery: profiles accumulate in config/spark across sessions
  // and summing them would mix sessions (tickServer ms/tick, shares). Without --profile, all discovered
  // profiles are summarized as before.
  const explicitProfiles = options.profilePaths.length > 0;
  const notes: string[] = [];
  const candidates = collectProfileFiles(instanceDir, rules, options.profilePaths, !explicitProfiles, notes);
  const profileFiles = candidates.json;
  const nativeProfileFiles = candidates.native;
  let nodesScanned = 0;
  const aggregated = new Map<string, ProfilerFinding>();

  for (const file of profileFiles) {
    const display = displayProfileName(instanceDir, file);
    const scan = scanProfileFile(file, display, rules, notes);
    nodesScanned += scan.nodesScanned;
    for (const finding of scan.findings) {
      const existing = aggregated.get(finding.suspect_id);
      if (existing === undefined) {
        aggregated.set(finding.suspect_id, {
          suspect_id: finding.suspect_id,
          label: finding.label,
          ...(finding.remediation === undefined ? {} : { remediation: finding.remediation }),
          matches: finding.matches,
          total_time: finding.total_time,
          top_nodes: [...finding.top_nodes],
        });
      } else {
        existing.matches += finding.matches;
        if (finding.total_time !== null) existing.total_time = (existing.total_time ?? 0) + finding.total_time;
        existing.top_nodes.push(...finding.top_nodes);
        existing.top_nodes = existing.top_nodes
          .sort((a, b) => {
            const at = a.time ?? -1;
            const bt = b.time ?? -1;
            if (bt !== at) return bt - at;
            return a.node < b.node ? -1 : a.node > b.node ? 1 : 0;
          })
          .slice(0, 5);
      }
    }
  }

  const findings = [...aggregated.values()].sort((a, b) => {
    const at = a.total_time ?? -1;
    const bt = b.total_time ?? -1;
    if (bt !== at) return bt - at;
    if (b.matches !== a.matches) return b.matches - a.matches;
    return a.suspect_id < b.suspect_id ? -1 : a.suspect_id > b.suspect_id ? 1 : 0;
  });

  const nativeInputs: SparkProfileInput[] = [];
  const nativeNotes: string[] = [];
  for (const file of nativeProfileFiles) {
    const display = displayProfileName(instanceDir, file);
    try {
      nativeInputs.push({ file: display, profile: readSparkProfileFile(file) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      nativeNotes.push(`could not parse spark profile ${display}: ${message}`);
    }
  }
  const profileSummary = summarizeSparkProfiles(nativeInputs, rules.profiler.suspects);
  if (explicitProfiles) {
    nativeNotes.push(
      "--profile given: auto-discovered .sparkprofile and JSON exports in config/spark, spark and logs were not summarized.",
    );
    for (const note of notes) {
      if (note.startsWith("--profile path not found")) nativeNotes.push(note);
    }
  }
  if (nativeNotes.length > 0) {
    profileSummary.notes = [...profileSummary.notes, ...nativeNotes].sort();
  }
  if (nativeProfileFiles.length > 0 && nativeInputs.length === 0) {
    profileSummary.skipped_reason = `All ${nativeProfileFiles.length} discovered spark .sparkprofile file(s) failed to parse (see notes).`;
  }

  return {
    jvm: {
      sources: [
        {
          file: auditRel,
          exists: auditText !== null,
          bytes: auditText === null ? 0 : byteLength(auditText),
          lines: auditText === null ? 0 : auditText.split(/\r?\n/).filter((l) => l.length > 0).length,
        },
        {
          file: instanceJsonRel,
          exists: instanceJson !== null,
          bytes: instanceJson === null ? 0 : byteLength(instanceJson),
          lines: instanceJson === null ? 0 : instanceJson.split(/\r?\n/).filter((l) => l.length > 0).length,
        },
      ],
      launches_total: launches.length,
      latest_launch: latestLaunch,
      last_nonempty_args_launch: lastNonEmpty,
      instance_override: override,
      effective,
      checks,
    },
    profiler: {
      files_scanned: profileFiles.length,
      files: profileFiles.map((file) => displayProfileName(instanceDir, file)),
      nodes_scanned: nodesScanned,
      findings,
      notes: notes.sort(),
      skipped_reason:
        profileFiles.length === 0
          ? explicitProfiles
            ? "No spark profiler JSON exports among the --profile path(s) given."
            : "No spark profiler JSON exports found (searched config/spark, spark, logs for *spark*.json / profile*.json / *.spark.json)."
          : null,
    },
    spark_profile_summary: profileSummary,
  };
}
