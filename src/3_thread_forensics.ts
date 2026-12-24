import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseLogText, type ParsedLogLine } from "./lib/logline.ts";
import type { InstanceLogs, LoadedTextFile } from "./lib/instance.ts";
import type { KnownPatterns } from "./lib/rules.ts";
import { byteLength, runCommand } from "./lib/util.ts";

export interface ThreadEvent {
  file: string;
  line: number;
  timestamp: string | null;
  epoch_ms: number | null;
  thread: string;
  level: string | null;
  logger: string | null;
  message: string;
}

export interface LastServerEvent extends ThreadEvent {
  mixin_apply: {
    mixin: string;
    config: string;
    target: string;
  } | null;
}

export interface SparkTimeoutEvent extends ThreadEvent {
  interval_seconds: number | null;
}

export interface LagEvent {
  file: string;
  line: number;
  timestamp: string | null;
  ms_behind: number;
  ticks_behind: number;
}

export interface LiveDumpThreadSummary {
  pid: string;
  main_class: string;
  file: string;
  bytes: number;
  server_thread_state: string | null;
  server_thread_top_frame: string | null;
  render_thread_state: string | null;
  render_thread_top_frame: string | null;
  deadlock_detected: boolean;
}

export interface LiveDumpSummary {
  attempted: true;
  jps_command: string | null;
  candidates: Array<{ pid: string; main_class: string }>;
  dumps: LiveDumpThreadSummary[];
  note: string | null;
}

export interface ThreadForensicsSummary {
  sources: Array<{ file: string; exists: boolean; bytes: number; lines: number }>;
  primary_source: string;
  decoupled_hang: {
    detected: boolean;
    explanation: string;
    render_hang_marker: ThreadEvent | null;
    last_server_stop: ThreadEvent | null;
    server_stop_after_marker: boolean;
    server_thread_events_after_marker: number;
    spark_timeouts_after_marker: number;
    last_server_thread_event: LastServerEvent | null;
  };
  last_server_thread_event: LastServerEvent | null;
  last_render_thread_event: ThreadEvent | null;
  spark_timeouts: {
    count: number;
    events: SparkTimeoutEvent[];
  };
  cant_keep_up: {
    count: number;
    worst: LagEvent | null;
  };
  live_dump: LiveDumpSummary | null;
}

function toEvent(line: ParsedLogLine, file: string): ThreadEvent {
  return {
    file,
    line: line.line,
    timestamp: line.timestamp,
    epoch_ms: line.epoch_ms,
    thread: line.thread ?? "",
    level: line.level,
    logger: line.logger,
    message: line.message,
  };
}

function toLastServerEvent(line: ParsedLogLine, file: string): LastServerEvent {
  const event = toEvent(line, file);
  const match = /Mixing (\S+) from (\S+) into (\S+)/.exec(line.message);
  return {
    ...event,
    mixin_apply:
      match === null
        ? null
        : {
            mixin: match[1] ?? "",
            config: match[2] ?? "",
            target: match[3] ?? "",
          },
  };
}

function isLater(candidate: LastServerEvent, current: LastServerEvent): boolean {
  if (candidate.epoch_ms !== null && current.epoch_ms !== null) return candidate.epoch_ms > current.epoch_ms;
  if (candidate.timestamp !== null && current.timestamp !== null) return candidate.timestamp > current.timestamp;
  return false;
}

function lastServerEventIn(file: LoadedTextFile, serverThread: string): LastServerEvent | null {
  if (!file.exists) return null;
  const lines = parseLogText(file.text);
  let last: LastServerEvent | null = null;
  for (const line of lines) {
    if (line.thread === serverThread) last = toLastServerEvent(line, file.relative_path);
  }
  return last;
}

function parseThreadBlock(dumpText: string, threadName: string): { state: string | null; top_frame: string | null } {
  const lines = dumpText.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`"${threadName}"`));
  if (start < 0) return { state: null, top_frame: null };
  let state: string | null = null;
  let topFrame: string | null = null;
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (i > start && line.startsWith('"') && line.includes(" nid=")) break;
    if (state === null) {
      const stateMatch = /java\.lang\.Thread\.State:\s*([A-Z_]+)/.exec(line);
      if (stateMatch?.[1] !== undefined) state = stateMatch[1];
    }
    if (topFrame === null && line.trimStart().startsWith("at ")) {
      topFrame = line.trim().slice(0, 240);
    }
    if (state !== null && topFrame !== null) break;
  }
  return { state, top_frame: topFrame };
}

function looksLikeMinecraft(mainClass: string): boolean {
  const lower = mainClass.toLowerCase();
  return (
    lower.includes("minecraft") ||
    lower.includes("neoforge") ||
    lower.includes("fabric") ||
    lower.includes("knot") ||
    lower.includes("bootstraplauncher") ||
    lower.includes("modlauncher") ||
    lower.includes("javaw") ||
    lower.includes("forge") ||
    lower.includes("quilt")
  );
}

async function captureLiveDump(outDir: string): Promise<LiveDumpSummary> {
  const candidates: Array<{ pid: string; main_class: string }> = [];
  let jpsCommand: string | null = null;
  let note: string | null = null;

  let jps = await runCommand("jps", ["-l"]);
  if (jps.ok) {
    jpsCommand = "jps -l";
  } else {
    jps = await runCommand("jps.exe", ["-l"]);
    if (jps.ok) {
      jpsCommand = "jps.exe -l";
    } else {
      note = `jps not available: ${jps.error ?? "command failed"}`;
    }
  }

  if (jpsCommand !== null) {
    for (const rawLine of jps.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      const match = /^(\d+)\s+(.*)$/.exec(line);
      if (match?.[1] === undefined) continue;
      const mainClass = (match[2] ?? "").trim();
      if (mainClass.length === 0) continue;
      if (mainClass.includes("Jps") || mainClass.includes("jdk.jcmd")) continue;
      candidates.push({ pid: match[1], main_class: mainClass });
    }
  }

  const selected = candidates.filter((c) => looksLikeMinecraft(c.main_class));
  const dumps: LiveDumpThreadSummary[] = [];

  if (selected.length === 0) {
    if (candidates.length === 0) {
      note = `${note ?? ""} no Java process found via ${jpsCommand ?? "jps"}; on WSL2 a Windows-hosted javaw.exe is not visible to Linux jps (use Windows jps.exe/jcmd.exe from the host JDK).`.trim();
    } else {
      note = `${note ?? ""} no Minecraft-like Java process among ${candidates.length} candidate(s)`.trim();
    }
    return { attempted: true, jps_command: jpsCommand, candidates, dumps, note };
  }

  mkdirSync(outDir, { recursive: true });
  for (const candidate of selected.slice(0, 3)) {
    const dump = await runCommand("jcmd", [candidate.pid, "Thread.print"], { maxBuffer: 128 * 1024 * 1024 });
    if (!dump.ok || dump.stdout.trim().length === 0) {
      note = `${note ?? ""} jcmd ${candidate.pid} Thread.print failed: ${dump.error ?? dump.stderr.trim()}`.trim();
      continue;
    }
    const fileName = `thread-dump-${candidate.pid}.txt`;
    writeFileSync(path.join(outDir, fileName), dump.stdout, { encoding: "utf8" });
    const server = parseThreadBlock(dump.stdout, "Server thread");
    const render = parseThreadBlock(dump.stdout, "Render thread");
    const deadlock = dump.stdout.includes("Found one Java-level deadlock") || dump.stdout.includes("Found a total of");
    dumps.push({
      pid: candidate.pid,
      main_class: candidate.main_class,
      file: fileName,
      bytes: byteLength(dump.stdout),
      server_thread_state: server.state,
      server_thread_top_frame: server.top_frame,
      render_thread_state: render.state,
      render_thread_top_frame: render.top_frame,
      deadlock_detected: deadlock,
    });
  }

  return { attempted: true, jps_command: jpsCommand, candidates, dumps, note };
}

export async function auditThreadForensics(
  instanceDir: string,
  rules: KnownPatterns,
  logs: InstanceLogs,
  options: { liveDump: boolean; outDir: string },
): Promise<ThreadForensicsSummary> {
  const signals = rules.log_signals;
  const serverThread = rules.thread.server_thread;
  const renderThread = rules.thread.render_thread;

  const primary = logs.latest_log.exists ? logs.latest_log : logs.debug_log;
  const lines = primary.exists ? parseLogText(primary.text) : [];

  const events: ThreadEvent[] = lines.map((line) => toEvent(line, primary.relative_path));

  let lastServerStop: ThreadEvent | null = null;
  let lastRenderHangMarker: ThreadEvent | null = null;
  let lastServerOnPrimary: LastServerEvent | null = null;
  let lastRenderEvent: ThreadEvent | null = null;
  const sparkTimeouts: SparkTimeoutEvent[] = [];
  let previousSparkEpoch: number | null = null;
  let cantKeepUpCount = 0;
  let worstLag: LagEvent | null = null;

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    const line = lines[i];
    if (event === undefined || line === undefined) continue;

    if (line.thread === serverThread) {
      lastServerOnPrimary = toLastServerEvent(line, primary.relative_path);
      if (line.message.includes(signals.stopping_server) || line.message.includes(signals.stopping_singleplayer)) {
        lastServerStop = event;
      }
    }
    if (line.thread === renderThread) {
      lastRenderEvent = event;
      if (line.message.includes(signals.stopping_jei) || line.message.includes(signals.logging_out)) {
        lastRenderHangMarker = event;
      }
    }
    if (line.message.includes(signals.spark_timeout)) {
      let interval: number | null = null;
      if (line.epoch_ms !== null && previousSparkEpoch !== null) {
        interval = Math.round(((line.epoch_ms - previousSparkEpoch) / 1000) * 1000) / 1000;
      }
      if (line.epoch_ms !== null) previousSparkEpoch = line.epoch_ms;
      sparkTimeouts.push({ ...event, interval_seconds: interval });
    }
    if (line.message.includes(signals.cant_keep_up)) {
      cantKeepUpCount += 1;
      const match = /Running (\d+)ms or (\d+) ticks behind/.exec(line.message);
      if (match !== null) {
        const ms = Number(match[1] ?? "0");
        const ticks = Number(match[2] ?? "0");
        if (worstLag === null || ms > worstLag.ms_behind) {
          worstLag = {
            file: primary.relative_path,
            line: line.line,
            timestamp: line.timestamp,
            ms_behind: ms,
            ticks_behind: ticks,
          };
        }
      }
    }
  }

  const lastServerDebug = lastServerEventIn(logs.debug_log, serverThread);
  let lastServer: LastServerEvent | null = lastServerOnPrimary;
  if (lastServerDebug !== null && (lastServer === null || isLater(lastServerDebug, lastServer))) {
    lastServer = lastServerDebug;
  }

  let serverStopAfterMarker = false;
  let serverEventsAfterMarker = 0;
  let sparkAfterMarker = 0;
  if (lastRenderHangMarker !== null) {
    serverStopAfterMarker = lastServerStop !== null && lastServerStop.line > lastRenderHangMarker.line;
    for (let i = lastRenderHangMarker.line; i < lines.length; i += 1) {
      const line = lines[i];
      if (line !== undefined && line.thread === serverThread) serverEventsAfterMarker += 1;
    }
    sparkAfterMarker = sparkTimeouts.filter((t) => t.line > (lastRenderHangMarker?.line ?? Number.MAX_SAFE_INTEGER)).length;
  }

  const detected =
    lastRenderHangMarker !== null && !serverStopAfterMarker && serverEventsAfterMarker === 0;

  let explanation = "No decoupled hang marker (Render thread Stopping JEI / LoggingOut without a matching Server thread stop) found.";
  if (lastRenderHangMarker !== null) {
    if (detected) {
      explanation = `Render thread logged a hang marker at line ${lastRenderHangMarker.line} (${lastRenderHangMarker.timestamp ?? "no timestamp"}) but the Server thread never logged a stop after it and produced ${serverEventsAfterMarker} event(s) afterwards; ${sparkAfterMarker} spark world-statistics timeout(s) occurred after the marker.${lastServer === null ? "" : ` Last Server thread event: ${lastServer.timestamp ?? "no timestamp"} ${lastServer.logger ?? ""}: ${lastServer.message}`}`;
    } else if (serverStopAfterMarker) {
      explanation = `Render thread logout marker at line ${lastRenderHangMarker.line} was followed by a Server thread stop at line ${lastServerStop?.line ?? 0} (normal shutdown).`;
    } else {
      explanation = `Render thread logout marker at line ${lastRenderHangMarker.line} was followed by ${serverEventsAfterMarker} Server thread event(s); server thread was still alive.`;
    }
  }

  const liveDump = options.liveDump ? await captureLiveDump(options.outDir) : null;

  return {
    sources: [
      {
        file: logs.latest_log.relative_path,
        exists: logs.latest_log.exists,
        bytes: logs.latest_log.bytes,
        lines: logs.latest_log.lines,
      },
      {
        file: logs.debug_log.relative_path,
        exists: logs.debug_log.exists,
        bytes: logs.debug_log.bytes,
        lines: logs.debug_log.lines,
      },
    ],
    primary_source: primary.relative_path,
    decoupled_hang: {
      detected,
      explanation,
      render_hang_marker: lastRenderHangMarker,
      last_server_stop: lastServerStop,
      server_stop_after_marker: serverStopAfterMarker,
      server_thread_events_after_marker: serverEventsAfterMarker,
      spark_timeouts_after_marker: sparkAfterMarker,
      last_server_thread_event: lastServer,
    },
    last_server_thread_event: lastServer,
    last_render_thread_event: lastRenderEvent,
    spark_timeouts: {
      count: sparkTimeouts.length,
      events: sparkTimeouts,
    },
    cant_keep_up: {
      count: cantKeepUpCount,
      worst: worstLag,
    },
    live_dump: liveDump,
  };
}
