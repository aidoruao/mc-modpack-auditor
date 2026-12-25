import path from "node:path";
import { isRecord, readTextFileOrNull, stripBom } from "../../src/lib/util.ts";
import type { FixAuditReport } from "../lib/audit_report.ts";

/**
 * Budget-only shader tuning (read-only analysis; the CLI performs any mutation).
 *
 * Grounding: orthogonal-engineering docs/methodology/DETERMINISTIC_AGENT_VERIFICATION.md
 * section 2 (Premise vs. Budget): a performance mandate reaches numeric budget keys only;
 * boolean/structural premise keys (SHADOW_CASTING, shader pack enabled, culling toggles)
 * are never flipped by this module. Every key it touches is classified and reported.
 *
 * Data: the RENDER_FORENSICS FRAME/STAGE records written by kubejs/client_scripts/
 * render_forensics.js (v2/v3) in logs/latest.log.
 */

export interface FpsSummary {
  windows: number;
  frames: number;
  span_ms: number;
  fps_weighted: number | null;
  median_fps: number | null;
  min_fps: number | null;
  max_fps: number | null;
  median_ms: number | null;
}

export interface StageTiming {
  stage: string;
  state: "on" | "off" | "unknown";
  samples: number;
  ms_weighted: number | null;
  ms_max: number | null;
}

export interface RenderTimingSummary {
  script_versions: number[];
  dominant_fb: string | null;
  frames: { shader_off: FpsSummary | null; shader_on: FpsSummary | null; unknown: FpsSummary | null };
  stages: StageTiming[];
}

export interface BudgetClassification {
  file: string;
  key: string;
  value: string;
  classification: "premise" | "budget" | "presentation";
  changed: boolean;
  note: string;
}

export interface TuningProposal {
  fix_id: string;
  file: string;
  key: string;
  current: string;
  proposed: string;
  rationale: string;
}

export interface ShaderBudgetAnalysis {
  notes: string[];
  live_max_shadow_render_distance: number | null;
  live_render_distance: number | null;
  render_timing: RenderTimingSummary;
  classifications: BudgetClassification[];
  proposals: TuningProposal[];
}

interface FrameRec {
  frames: number;
  span_ms: number;
  fps: number;
  ms: number | null;
  fb: string | null;
  state: "on" | "off" | "unknown";
}

interface StageRec {
  stage: string;
  samples: number | null;
  ms: number | null;
  ms_max: number | null;
  state: "on" | "off" | "unknown";
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const a = sorted[mid - 1];
  const b = sorted[mid];
  if (a === undefined || b === undefined) return null;
  return (a + b) / 2;
}

function stateOf(value: unknown): "on" | "off" | "unknown" {
  if (value === true) return "on";
  if (value === false) return "off";
  return "unknown";
}

function scanRenderForensics(text: string): { versions: number[]; frames: FrameRec[]; stages: StageRec[] } {
  const versions = new Set<number>();
  const frames: FrameRec[] = [];
  const stages: StageRec[] = [];
  const marker = "[RENDER_FORENSICS] ";
  for (const rawLine of text.split("\n")) {
    const idx = rawLine.indexOf(marker);
    if (idx < 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine.slice(idx + marker.length).trim());
    } catch {
      continue;
    }
    if (!isRecord(parsed) || typeof parsed.event !== "string") continue;
    if (parsed.event === "INIT") {
      if (typeof parsed.version === "number" && Number.isFinite(parsed.version)) versions.add(parsed.version);
      continue;
    }
    if (parsed.event === "FRAME") {
      const fr = typeof parsed.frames === "number" ? parsed.frames : null;
      const span = typeof parsed.span_ms === "number" ? parsed.span_ms : null;
      const fps = typeof parsed.fps === "number" ? parsed.fps : null;
      if (fr === null || span === null || fps === null) continue;
      frames.push({
        frames: fr,
        span_ms: span,
        fps,
        ms: typeof parsed.ms === "number" ? parsed.ms : null,
        fb: typeof parsed.fb === "string" ? parsed.fb : null,
        state: stateOf(parsed.shader_pack_in_use),
      });
      continue;
    }
    if (parsed.event === "STAGE") {
      const stage = typeof parsed.stage === "string" ? parsed.stage : null;
      if (stage === null) continue;
      stages.push({
        stage,
        samples: typeof parsed.samples === "number" ? parsed.samples : null,
        ms: typeof parsed.ms === "number" ? parsed.ms : null,
        ms_max: typeof parsed.ms_max === "number" ? parsed.ms_max : null,
        state: stateOf(parsed.shader_pack_in_use),
      });
    }
  }
  return {
    versions: [...versions].sort((a, b) => a - b),
    frames,
    stages,
  };
}

function fpsSummary(records: FrameRec[]): FpsSummary | null {
  if (records.length === 0) return null;
  let frames = 0;
  let span = 0;
  for (const r of records) {
    frames += r.frames;
    span += r.span_ms;
  }
  const msValues: number[] = [];
  for (const r of records) if (r.ms !== null) msValues.push(r.ms);
  const medianMs = median(msValues);
  const fpsValues = records.map((r) => r.fps);
  const medFps = median(fpsValues);
  return {
    windows: records.length,
    frames: round2(frames),
    span_ms: round2(span),
    fps_weighted: span > 0 ? round2((frames * 1000) / span) : null,
    median_fps: medFps === null ? null : round2(medFps),
    min_fps: fpsValues.length === 0 ? null : round2(Math.min(...fpsValues)),
    max_fps: fpsValues.length === 0 ? null : round2(Math.max(...fpsValues)),
    median_ms: medianMs === null ? null : round2(medianMs),
  };
}

/**
 * render_forensics.js v2 counted a "frame" on every repeated stage name; with a shader pack
 * active Iris' shadow pass repeats the RenderType stages, so v2 shader-on FRAME records have
 * frames and fps doubled and ms/frame-start gap halved. v3 fixes the frame boundary
 * (after_level). Convert v2 shader-on records back to real frames before summarising.
 */
function normaliseV2(versions: number[], frames: FrameRec[]): FrameRec[] {
  const newest = versions.length === 0 ? null : versions[versions.length - 1] ?? null;
  if (newest !== 2) return frames;
  return frames.map((r) => {
    if (r.state !== "on") return r;
    return { ...r, frames: r.frames / 2, fps: r.fps / 2, ms: r.ms === null ? null : r.ms * 2 };
  });
}

function dominantFeedback(records: FrameRec[]): string | null {
  const counts = new Map<string, number>();
  for (const r of records) {
    if (r.fb === null) continue;
    counts.set(r.fb, (counts.get(r.fb) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = -1;
  for (const key of [...counts.keys()].sort()) {
    const count = counts.get(key) ?? 0;
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

function stageTimings(records: StageRec[]): StageTiming[] {
  interface Acc {
    stage: string;
    state: "on" | "off" | "unknown";
    weight: number;
    weighted_ms: number;
    has_ms: boolean;
    samples: number;
    ms_max: number | null;
  }
  const map = new Map<string, Acc>();
  for (const r of records) {
    const key = `${r.stage}\u0000${r.state}`;
    let acc = map.get(key);
    if (acc === undefined) {
      acc = { stage: r.stage, state: r.state, weight: 0, weighted_ms: 0, has_ms: false, samples: 0, ms_max: null };
      map.set(key, acc);
    }
    const weight = r.samples !== null && r.samples > 0 ? r.samples : 1;
    acc.samples += weight;
    if (r.ms !== null) {
      acc.weight += weight;
      acc.weighted_ms += r.ms * weight;
      acc.has_ms = true;
    }
    if (r.ms_max !== null && (acc.ms_max === null || r.ms_max > acc.ms_max)) acc.ms_max = r.ms_max;
  }
  const out: StageTiming[] = [];
  for (const acc of map.values()) {
    out.push({
      stage: acc.stage,
      state: acc.state,
      samples: acc.samples,
      ms_weighted: acc.has_ms && acc.weight > 0 ? round2(acc.weighted_ms / acc.weight) : null,
      ms_max: acc.ms_max === null ? null : round2(acc.ms_max),
    });
  }
  out.sort((a, b) => {
    if (a.state !== b.state) return a.state < b.state ? -1 : 1;
    if (a.stage !== b.stage) return a.stage < b.stage ? -1 : 1;
    return 0;
  });
  return out;
}

interface KeyValue {
  key: string;
  value: string;
  line_number: number;
  raw_line: string;
}

export function parseKeyValueLines(text: string): KeyValue[] {
  const out: KeyValue[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key.length === 0) continue;
    out.push({ key, value: trimmed.slice(eq + 1).trim(), line_number: i + 1, raw_line: raw });
  }
  return out;
}

function findValue(entries: KeyValue[], key: string): string | null {
  for (const entry of entries) {
    if (entry.key === key) return entry.value;
  }
  return null;
}

/**
 * Classify every key of config/turbofps.json as premise (boolean feature toggle), budget
 * (numeric bound) or presentation (numeric that only changes how the image looks).
 * Shared by shader-budget-tuning and entity-shader-budget so both resolvers report the
 * same classification for the same file.
 */
export function classifyTurbofpsKeys(text: string): BudgetClassification[] {
  const classifications: BudgetClassification[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch {
    return classifications;
  }
  if (!isRecord(parsed)) return classifications;
  const presentationNumeric = new Set(["sharpness", "upscaleMode"]);
  for (const key of Object.keys(parsed).sort()) {
    const value = parsed[key];
    const file = "config/turbofps.json";
    if (typeof value === "boolean") {
      const cls: BudgetClassification["classification"] = key === "hud" ? "presentation" : "premise";
      classifications.push({
        file,
        key,
        value: String(value),
        classification: cls,
        changed: false,
        note: cls === "premise" ? "feature toggle: not changed (premise)" : "presentation toggle: not changed",
      });
    } else if (typeof value === "number") {
      const cls: BudgetClassification["classification"] = presentationNumeric.has(key) ? "presentation" : "budget";
      classifications.push({
        file,
        key,
        value: String(value),
        classification: cls,
        changed: false,
        note: "observed only; not changed by this resolution",
      });
    }
  }
  return classifications;
}

export function analyseShaderBudget(instanceDir: string, report?: FixAuditReport): ShaderBudgetAnalysis {
  const notes: string[] = [];
  const classifications: BudgetClassification[] = [];
  const proposals: TuningProposal[] = [];

  const latestPath = path.join(instanceDir, "logs", "latest.log");
  const latestText = readTextFileOrNull(latestPath);
  let renderTiming: RenderTimingSummary = {
    script_versions: [],
    dominant_fb: null,
    frames: { shader_off: null, shader_on: null, unknown: null },
    stages: [],
  };
  if (latestText === null) {
    notes.push("logs/latest.log not found; no RENDER_FORENSICS timing data.");
  } else {
    const scan = scanRenderForensics(latestText);
    const frames = normaliseV2(scan.versions, scan.frames);
    const domFb = dominantFeedback(frames);
    const steady = domFb === null ? frames : frames.filter((f) => f.fb === domFb);
    renderTiming = {
      script_versions: scan.versions,
      dominant_fb: domFb,
      frames: {
        shader_off: fpsSummary(steady.filter((f) => f.state === "off")),
        shader_on: fpsSummary(steady.filter((f) => f.state === "on")),
        unknown: fpsSummary(steady.filter((f) => f.state === "unknown")),
      },
      stages: stageTimings(scan.stages),
    };
    if (scan.frames.length === 0) notes.push("No RENDER_FORENSICS FRAME records in logs/latest.log.");
    if (scan.versions.includes(2)) {
      notes.push("RENDER_FORENSICS script version 2 present: STAGE ms is the interval from the previous stage callback to this stage; shader-on FRAME fps/frames were halved and ms doubled for this analysis (v2 counted the shadow-pass repeat as a frame).");
    }
    if (scan.versions.includes(3)) {
      notes.push("RENDER_FORENSICS script version 3 present: STAGE ms is the wall-clock gap from this stage callback to the next stage callback.");
    }
    if (!scan.versions.includes(3) && scan.versions.includes(2)) {
      notes.push("This log was written by render_forensics.js v2 (the installed script is newer); a re-run writes gap-to-next-stage STAGE timings.");
    }
    if (domFb !== null) {
      notes.push(`FPS summary restricted to the dominant framebuffer size ${domFb} (${steady.length}/${frames.length} FRAME windows) to avoid comparing loading-window resolutions.`);
    }
  }

  const irisPath = path.join(instanceDir, "config", "iris.properties");
  const irisText = readTextFileOrNull(irisPath);
  const irisEntries = irisText === null ? [] : parseKeyValueLines(irisText);
  if (irisText === null) notes.push("config/iris.properties not found.");
  const shadowCurrentRaw = findValue(irisEntries, "maxShadowRenderDistance");
  const shadowCurrent = shadowCurrentRaw !== null && Number.isFinite(Number(shadowCurrentRaw)) ? Number(shadowCurrentRaw) : null;

  const optionsPath = path.join(instanceDir, "options.txt");
  const optionsText = readTextFileOrNull(optionsPath);
  let renderDistance: number | null = null;
  if (optionsText !== null) {
    for (const rawLine of optionsText.split(/\r?\n/)) {
      if (rawLine.startsWith("renderDistance:")) {
        const n = Number(rawLine.slice("renderDistance:".length).trim());
        if (Number.isFinite(n)) renderDistance = n;
      }
    }
  }
  if (renderDistance === null) notes.push("options.txt renderDistance not found; no numeric budget anchor.");
  if (irisText !== null && report !== undefined && report.iris.max_shadow_render_distance !== shadowCurrent) {
    notes.push(
      `audit report max_shadow_render_distance=${report.iris.max_shadow_render_distance ?? "null"} differs from live iris.properties maxShadowRenderDistance=${shadowCurrent ?? "null"} (stale report?)`,
    );
  }

  if (shadowCurrent !== null) {
    classifications.push({
      file: "config/iris.properties",
      key: "maxShadowRenderDistance",
      value: String(shadowCurrent),
      classification: "budget",
      changed: false,
      note: "numeric chunk radius bound for shadow geometry (Premise vs Budget: budget)",
    });
  }
  for (const entry of irisEntries) {
    if (entry.key === "maxShadowRenderDistance") continue;
    if (entry.key === "enableShaders" || entry.key === "allowUnknownShaders" || entry.key === "enableDebugOptions") {
      classifications.push({
        file: "config/iris.properties",
        key: entry.key,
        value: entry.value,
        classification: "premise",
        changed: false,
        note: "Iris feature switch: not changed",
      });
    }
  }

  const turbofpsText = readTextFileOrNull(path.join(instanceDir, "config", "turbofps.json"));
  if (turbofpsText !== null) classifications.push(...classifyTurbofpsKeys(turbofpsText));

  const packName = report?.iris.shader_pack ?? findValue(irisEntries, "shaderPack");
  if (packName !== null && packName.length > 0) {
    const sidecarText = readTextFileOrNull(path.join(instanceDir, "shaderpacks", `${packName}.txt`));
    if (sidecarText !== null) {
      for (const entry of parseKeyValueLines(sidecarText)) {
        const isBool = entry.value === "true" || entry.value === "false";
        const cls: BudgetClassification["classification"] = isBool ? "premise" : "budget";
        classifications.push({
          file: `shaderpacks/${packName}.txt`,
          key: entry.key,
          value: entry.value,
          classification: cls,
          changed: false,
          note: "observed only; pack preset left unchanged",
        });
      }
    }
    if (report !== undefined) {
      const pack = report.shaderpacks.find((p) => p.name === packName);
      if (pack !== undefined) {
        const shadowCasting = pack.defines.find((d) => d.name === "SHADOW_CASTING");
        if (shadowCasting !== undefined) {
          classifications.push({
            file: `shaderpacks/${packName}`,
            key: "SHADOW_CASTING",
            value: shadowCasting.distinct_values.length > 0 ? shadowCasting.distinct_values.join("|") : "defined",
            classification: "premise",
            changed: false,
            note: "shadows remain enabled; the budget change never touches this premise",
          });
        }
      }
    }
  }

  if (shadowCurrent !== null && renderDistance !== null) {
    const proposed = Math.max(4, Math.min(shadowCurrent, Math.ceil(renderDistance / 2)));
    if (proposed < shadowCurrent) {
      const on = renderTiming.frames.shader_on;
      const off = renderTiming.frames.shader_off;
      const stageOn = renderTiming.stages.filter((s) => s.state === "on");
      const pick = (name: string): string => {
        const s = stageOn.find((x) => x.stage.endsWith(name));
        return s === undefined || s.ms_weighted === null ? `${name}=n/a` : `${name}=${s.ms_weighted}ms`;
      };
      const dataText =
        `RENDER_FORENSICS (fb=${renderTiming.dominant_fb ?? "n/a"}): shader-on median fps ${on?.median_fps ?? "n/a"} ` +
        `(range ${on?.min_fps ?? "n/a"}–${on?.max_fps ?? "n/a"}, windows=${on?.windows ?? 0}); shader-off median fps ` +
        `${off?.median_fps ?? "n/a"} (range ${off?.min_fps ?? "n/a"}–${off?.max_fps ?? "n/a"}, windows=${off?.windows ?? 0}); ` +
        `shader-on stage gaps: ${pick("after_solid_blocks")}, ${pick("after_entities")}, ${pick("after_translucent_blocks")}, ${pick("after_level")}.`;
      proposals.push({
        fix_id: "shader-budget-tuning",
        file: "config/iris.properties",
        key: "maxShadowRenderDistance",
        current: String(shadowCurrent),
        proposed: String(proposed),
        rationale:
          `${dataText} Budget rule (OE DETERMINISTIC_AGENT_VERIFICATION 2.1-2.4): maxShadowRenderDistance is a numeric ` +
          `chunk-radius bound (budget); new value = max(4, min(current, ceil(renderDistance/2))) = ` +
          `max(4, min(${shadowCurrent}, ceil(${renderDistance}/2))) = ${proposed}. SHADOW_CASTING and enableShaders stay unchanged.`,
      });
    } else {
      notes.push(
        `maxShadowRenderDistance=${shadowCurrent} already at or below ceil(renderDistance/2)=${Math.ceil(renderDistance / 2)}; no budget change proposed.`,
      );
    }
  }

  classifications.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.key !== b.key) return a.key < b.key ? -1 : 1;
    return 0;
  });

  return {
    notes,
    live_max_shadow_render_distance: shadowCurrent,
    live_render_distance: renderDistance,
    render_timing: renderTiming,
    classifications,
    proposals,
  };
}
