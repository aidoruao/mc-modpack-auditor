#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dirExists, isRecord, listDirSorted, readTextFileOrNull, sha256Hex, stripBom } from "../src/lib/util.ts";
import { loadFixAuditReport } from "./lib/audit_report.ts";
import type { FixAuditReport } from "./lib/audit_report.ts";
import { analyseShaderBudget } from "./tuning/shader-budget-tuning.ts";
import type { ShaderBudgetAnalysis } from "./tuning/shader-budget-tuning.ts";
import { analyseEntityShaderBudget, readTurbofpsDocument } from "./tuning/entity-shader-budget.ts";
import type { EntityShaderBudgetAnalysis } from "./tuning/entity-shader-budget.ts";
import { analyseImmersiveSeasonsBudget, readImmersiveSeasonsDocument } from "./tuning/immersive-seasons-budget.ts";
import type { ImmersiveSeasonsAnalysis } from "./tuning/immersive-seasons-budget.ts";

/**
 * fixes-and-resolutions CLI — the mutation layer, strictly separate from the read-only
 * auditor in src/ (src/run_audit.ts never imports anything from this directory).
 *
 *   --audit-report <path>  findings that authorize a fix (preconditions are checked)
 *   --dry-run              default; prints preconditions, exact diffs, target jars, .bak paths
 *   --apply                performs the actions: .bak.<UTC> backup, pre/post SHA-256 in state.json
 *   --revert               restores .bak files / removes added jars and verifies SHA-256
 *   --state <path>         state file (default: fixes-and-resolutions/state.json)
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE = path.join(HERE, "state.json");

interface RegistryFix {
  id: string;
  kind: string;
  title: string;
  description?: string;
  jar_source?: string;
  jar_target_name?: string;
  jar_sha256?: string;
  patch_dir?: string;
  module?: string;
  /** Local overlay (jar-install): jar names (prefix, e.g. "spore") that must be enabled in mods/. */
  requires_mods?: string[];
  /** Local overlay (config-tuning): one numeric JSON key edit. */
  config_edit?: { file: string; key: string; from: number; to: number };
}

interface Registry {
  schema_version: string;
  fixes: RegistryFix[];
}

interface Precondition {
  name: string;
  ok: boolean;
  detail: string;
}

interface FileEdit {
  key: string;
  old_value: string;
  new_value: string;
  line_number: number;
  old_line: string;
  new_line: string;
}

type Action =
  | { type: "copy-jar"; source: string; target: string; target_existed: boolean; target_pre_sha256: string | null }
  | { type: "edit-lines"; file: string; edits: FileEdit[] };

interface FixPlan {
  id: string;
  kind: string;
  title: string;
  preconditions: Precondition[];
  applicable: boolean;
  actions: Action[];
  notes: string[];
  analysis: ShaderBudgetAnalysis | EntityShaderBudgetAnalysis | ImmersiveSeasonsAnalysis | null;
}

interface AppliedEntry {
  fix_id: string;
  applied_at: string;
  target: string;
  action: "added" | "replaced" | "edited";
  backup: string | null;
  pre_sha256: string | null;
  post_sha256: string;
}

interface HistoryEntry {
  fix_id: string;
  reverted_at: string;
  target: string;
  action: string;
  backup: string | null;
  restored_sha256: string | null;
}

interface StateFile {
  schema_version: string;
  applied: AppliedEntry[];
  history: HistoryEntry[];
}

interface CliOptions {
  auditReport: string | null;
  dryRun: boolean;
  apply: boolean;
  revert: boolean;
  statePath: string;
  localDir: string;
  help: boolean;
  error: string | null;
}

function usage(): string {
  return [
    "Usage: node fixes-and-resolutions/apply_resolutions.ts --audit-report <audit-report.json> [--dry-run | --apply]",
    "       node fixes-and-resolutions/apply_resolutions.ts --revert [--state <path>]",
    "",
    "Options:",
    "  --audit-report <path>  audit-report.json used as read-only input (preconditions are verified)",
    "  --dry-run              print preconditions, exact diffs, target jars and .bak paths (default)",
    "  --apply                apply applicable fixes (timestamped .bak.<UTC> backups, SHA-256 in state.json)",
    "  --revert               restore backups / remove added jars and verify SHA-256",
    "  --state <path>         state file (default: fixes-and-resolutions/state.json)",
    "  --help                 show this help",
  ].join("\n");
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    auditReport: null,
    dryRun: false,
    apply: false,
    revert: false,
    statePath: DEFAULT_STATE,
    localDir: path.join(HERE, "..", "local"),
    help: false,
    error: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--apply") options.apply = true;
    else if (arg === "--revert") options.revert = true;
    else if (arg === "--audit-report") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--audit-report requires a path";
        break;
      }
      options.auditReport = value;
      i += 1;
    } else if (arg === "--state") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--state requires a path";
        break;
      }
      options.statePath = value;
      i += 1;
    } else if (arg === "--local-dir") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--local-dir requires a path";
        break;
      }
      options.localDir = value;
      i += 1;
    } else if (arg.startsWith("--")) {
      options.error = `unknown option: ${arg}`;
      break;
    } else {
      options.error = `unexpected argument: ${arg}`;
      break;
    }
  }
  if (options.error === null) {
    if (options.apply && options.revert) options.error = "--apply and --revert are mutually exclusive";
    else if (options.dryRun && options.apply) options.error = "--dry-run and --apply are mutually exclusive";
    else if (options.dryRun && options.revert) options.error = "--dry-run and --revert are mutually exclusive";
  }
  return options;
}

function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function fileSha(filePath: string): string {
  return sha256Hex(readFileSync(filePath));
}

function normaliseRegistryFix(raw: unknown): RegistryFix | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.kind !== "string" || typeof raw.title !== "string") return null;
  const fix: RegistryFix = {
    id: raw.id,
    kind: raw.kind,
    title: raw.title,
    description: typeof raw.description === "string" ? raw.description : undefined,
    jar_source: typeof raw.jar_source === "string" ? raw.jar_source : undefined,
    jar_target_name: typeof raw.jar_target_name === "string" ? raw.jar_target_name : undefined,
    jar_sha256: typeof raw.jar_sha256 === "string" ? raw.jar_sha256 : undefined,
    patch_dir: typeof raw.patch_dir === "string" ? raw.patch_dir : undefined,
    module: typeof raw.module === "string" ? raw.module : undefined,
  };
  if (Array.isArray(raw.requires_mods) && raw.requires_mods.every((m) => typeof m === "string")) {
    fix.requires_mods = raw.requires_mods as string[];
  }
  if (isRecord(raw.config_edit)) {
    const ce = raw.config_edit;
    if (
      typeof ce.file === "string" &&
      typeof ce.key === "string" &&
      typeof ce.from === "number" &&
      typeof ce.to === "number"
    ) {
      fix.config_edit = { file: ce.file, key: ce.key, from: ce.from, to: ce.to };
    }
  }
  return fix;
}

/**
 * Base registry plus an optional local overlay (local/registry.json by default). Local entries with
 * the same id replace the base entry; new local entries are appended in sorted id order. The merge
 * is deterministic and never mutates registry.json on disk.
 */
function loadRegistry(localDir: string): Registry {
  const text = readTextFileOrNull(path.join(HERE, "registry.json"));
  if (text === null) throw new Error("registry.json not found");
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed.fixes)) throw new Error("registry.json has no fixes[]");
  const baseFixes: RegistryFix[] = [];
  for (const raw of parsed.fixes) {
    const fix = normaliseRegistryFix(raw);
    if (fix !== null) baseFixes.push(fix);
  }
  const overlayText = readTextFileOrNull(path.join(localDir, "registry.json"));
  if (overlayText === null) {
    return { schema_version: typeof parsed.schema_version === "string" ? parsed.schema_version : "1.0.0", fixes: baseFixes };
  }
  const overlayParsed: unknown = JSON.parse(stripBom(overlayText));
  if (!isRecord(overlayParsed) || !Array.isArray(overlayParsed.fixes)) {
    throw new Error("local/registry.json has no fixes[]");
  }
  const localById = new Map<string, RegistryFix>();
  for (const raw of overlayParsed.fixes) {
    const fix = normaliseRegistryFix(raw);
    if (fix !== null) localById.set(fix.id, fix);
  }
  const merged: RegistryFix[] = baseFixes.map((fix) => localById.get(fix.id) ?? fix);
  const baseIds = new Set(baseFixes.map((fix) => fix.id));
  const added = [...localById.values()].filter((fix) => !baseIds.has(fix.id));
  added.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  merged.push(...added);
  return {
    schema_version: typeof overlayParsed.schema_version === "string" ? overlayParsed.schema_version : typeof parsed.schema_version === "string" ? parsed.schema_version : "1.0.0",
    fixes: merged,
  };
}

// ---------------------------------------------------------------------------
// Planning (read-only)
// ---------------------------------------------------------------------------

/** Resolve a jar path from a registry entry: absolute, or relative to the repo root or fixes-and-resolutions/. */
function resolveJarSource(jarSource: string): string {
  if (path.isAbsolute(jarSource)) return jarSource;
  const fromRepo = path.join(HERE, "..", jarSource);
  if (existsSync(fromRepo)) return fromRepo;
  return path.join(HERE, jarSource);
}

/** Local overlay jar-install: copy a built Mixin jar after sha256 + optional requires_mods checks. */
function planGenericJarInstall(instanceDir: string, fix: RegistryFix): FixPlan {
  const pre: Precondition[] = [];
  const notes: string[] = [];
  const modsDir = path.join(instanceDir, "mods");
  const modEntries = dirExists(modsDir) ? listDirSorted(modsDir) : [];
  for (const prefix of fix.requires_mods ?? []) {
    const re = new RegExp("^" + prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ".*\\.jar$", "i");
    const enabled = modEntries.find((n) => re.test(n));
    pre.push({
      name: `instance: ${prefix} jar enabled in mods/`,
      ok: enabled !== undefined,
      detail: enabled ?? `no ${prefix}*.jar in mods/`,
    });
  }
  let source: string | null = null;
  let target = "";
  let targetExisted = false;
  let targetPre: string | null = null;
  if (fix.jar_source === undefined) {
    pre.push({ name: "fix: registry jar_source", ok: false, detail: "local entry has no jar_source" });
  } else {
    source = resolveJarSource(fix.jar_source);
    const found = existsSync(source);
    pre.push({ name: "fix: built patch jar present", ok: found, detail: source });
    if (found) {
      const actual = fileSha(source);
      const matches = fix.jar_sha256 !== undefined && actual === fix.jar_sha256;
      pre.push({
        name: "fix: patch jar sha256 matches registry entry",
        ok: matches,
        detail: `sha256=${actual}${matches ? "" : ` registry=${fix.jar_sha256 ?? "(none)"}`}`,
      });
      const targetName = fix.jar_target_name ?? path.basename(source);
      target = path.join(modsDir, targetName);
      targetExisted = existsSync(target);
      targetPre = targetExisted ? fileSha(target) : null;
    }
  }
  if (targetExisted && targetPre !== null && fix.jar_sha256 !== undefined && targetPre === fix.jar_sha256) {
    pre.push({ name: "instance: not already installed with the same sha256", ok: false, detail: "already installed (same sha256); nothing to do" });
  }
  const actions: Action[] = [];
  if (source !== null && target.length > 0) {
    actions.push({ type: "copy-jar", source, target, target_existed: targetExisted, target_pre_sha256: targetPre });
  }
  if (fix.description !== undefined) notes.push(fix.description);
  return { id: fix.id, kind: fix.kind, title: fix.title, preconditions: pre, applicable: pre.every((p) => p.ok), actions, notes, analysis: null };
}

/** Local overlay config-tuning: one numeric JSON key edit with a parse-only-that-key simulation. */
function planGenericConfigNumeric(instanceDir: string, fix: RegistryFix): FixPlan {
  const pre: Precondition[] = [];
  const notes: string[] = [];
  const ce = fix.config_edit;
  if (ce === undefined) {
    pre.push({ name: "fix: registry config_edit", ok: false, detail: "local entry has no config_edit {file,key,from,to}" });
    return { id: fix.id, kind: fix.kind, title: fix.title, preconditions: pre, applicable: false, actions: [], notes, analysis: null };
  }
  const filePath = path.resolve(instanceDir, ce.file);
  const text = readTextFileOrNull(filePath);
  pre.push({ name: "instance: config file exists", ok: text !== null, detail: ce.file });
  let edits: FileEdit[] = [];
  if (text !== null) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(stripBom(text));
    } catch (error) {
      pre.push({ name: "instance: config parses as JSON", ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
    if (parsed !== null) {
      const record = isRecord(parsed) ? parsed : null;
      const current = record !== null ? record[ce.key] : undefined;
      pre.push({
        name: `instance: ${ce.key} equals the expected from value`,
        ok: typeof current === "number" && current === ce.from,
        detail: `current=${String(current)} expected=${String(ce.from)}`,
      });
      const lines = text.split(/\r?\n/);
      const found = findJsonNumberLine(lines, ce.key, String(ce.to));
      if (found !== null && found.value === ce.from) {
        edits = [{
          key: ce.key,
          old_value: String(ce.from),
          new_value: String(ce.to),
          line_number: found.index + 1,
          old_line: found.old_line,
          new_line: found.new_line,
        }];
      }
      pre.push({
        name: "instance: config line found for the proposal",
        ok: edits.length === 1,
        detail: edits.length === 1 ? `line ${edits[0]?.line_number ?? "?"}` : "key line not found / value differs",
      });
      if (edits.length === 1) {
        try {
          const candidate = applyEditsToText(text, edits);
          const after: unknown = JSON.parse(stripBom(candidate));
          const afterRecord = isRecord(after) ? after : null;
          const keys = new Set([...Object.keys(record ?? {}), ...Object.keys(afterRecord ?? {})]);
          let ok = afterRecord !== null;
          for (const key of keys) {
            if (key === ce.key) {
              if (afterRecord?.[key] !== ce.to) ok = false;
            } else if (JSON.stringify(record?.[key]) !== JSON.stringify(afterRecord?.[key])) {
              ok = false;
            }
          }
          pre.push({ name: "instance: simulated edit parses and only changes the proposed key", ok, detail: ok ? "only the key changes" : "unexpected change" });
        } catch (error) {
          pre.push({ name: "instance: simulated edit parses and only changes the proposed key", ok: false, detail: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }
  const actions: Action[] = edits.length > 0 ? [{ type: "edit-lines", file: filePath, edits }] : [];
  if (fix.description !== undefined) notes.push(fix.description);
  return { id: fix.id, kind: fix.kind, title: fix.title, preconditions: pre, applicable: pre.every((p) => p.ok), actions, notes, analysis: null };
}
// ---------------------------------------------------------------------------
// Planning (read-only)
// ---------------------------------------------------------------------------

function planDepthCompat(instanceDir: string, report: FixAuditReport, fix: RegistryFix): FixPlan {
  const pre: Precondition[] = [];
  const notes: string[] = [];

  const candidate = report.depth_blit_candidates.find(
    (c) => c.class.includes("HighlightRenderer$ShaderChain") && c.method === "clearDepth",
  );
  pre.push({
    name: "report: depth_blit_candidate kubejs HighlightRenderer$ShaderChain#clearDepth",
    ok: candidate !== undefined,
    detail: candidate
      ? `${candidate.jar} ${candidate.class}#${candidate.method} (${candidate.kind})`
      : `not in depth_blit_candidates (${report.depth_blit_candidates.length} candidate(s))`,
  });

  const msgKey = Object.keys(report.gl_errors.by_message).find(
    (m) => m.includes("Depth formats do not match") && (report.gl_errors.by_message[m] ?? 0) > 0,
  );
  pre.push({
    name: "report: GL error 'Depth formats do not match' observed",
    ok: msgKey !== undefined,
    detail: msgKey !== undefined ? `count=${report.gl_errors.by_message[msgKey] ?? 0}` : `gl_errors.total=${report.gl_errors.total}`,
  });

  const modsDir = path.join(instanceDir, "mods");
  const modEntries = dirExists(modsDir) ? listDirSorted(modsDir) : [];
  const kubejs = modEntries.find((n) => /^kubejs.*\.jar$/.test(n));
  const anthology = modEntries.find((n) => /^anthology.*\.jar$/.test(n));
  const anthologyDisabled = modEntries.find((n) => /^anthology.*\.jar\.disabled$/.test(n));
  pre.push({
    name: "instance: kubejs jar enabled in mods/",
    ok: kubejs !== undefined,
    detail: kubejs ?? "no kubejs*.jar in mods/",
  });
  pre.push({
    name: "instance: anthology jar enabled in mods/",
    ok: anthology !== undefined,
    detail: anthology ?? (anthologyDisabled ? `${anthologyDisabled} is disabled; re-enable anthology first` : "no anthology*.jar in mods/"),
  });

  let source: string | null = null;
  let target = "";
  let targetExisted = false;
  let targetPre: string | null = null;
  if (fix.jar_source !== undefined) {
    source = path.join(HERE, fix.jar_source);
    const exists = existsSync(source);
    pre.push({ name: "fix: built compat jar present", ok: exists, detail: source });
    if (exists) {
      const actual = fileSha(source);
      const matches = fix.jar_sha256 !== undefined && actual === fix.jar_sha256;
      pre.push({
        name: "fix: compat jar sha256 matches registry.json",
        ok: matches,
        detail: `sha256=${actual}${matches ? "" : ` registry=${fix.jar_sha256 ?? "(none)"}`}`,
      });
      const targetName = fix.jar_target_name ?? path.basename(source);
      target = path.join(modsDir, targetName);
      targetExisted = existsSync(target);
      targetPre = targetExisted ? fileSha(target) : null;
    }
  } else {
    pre.push({ name: "fix: registry jar_source", ok: false, detail: "registry entry has no jar_source" });
  }

  const actions: Action[] = [];
  if (source !== null && target.length > 0) {
    actions.push({ type: "copy-jar", source, target, target_existed: targetExisted, target_pre_sha256: targetPre });
  }
  if (fix.description !== undefined) notes.push(fix.description);
  return {
    id: fix.id,
    kind: fix.kind,
    title: fix.title,
    preconditions: pre,
    applicable: pre.every((p) => p.ok),
    actions,
    notes,
    analysis: null,
  };
}

function planShaderBudget(instanceDir: string, report: FixAuditReport, fix: RegistryFix): FixPlan {
  const analysis = analyseShaderBudget(instanceDir, report);
  const pre: Precondition[] = [];
  const notes: string[] = [...analysis.notes];

  pre.push({
    name: "report: iris enableShaders=true",
    ok: report.iris.enable_shaders === true,
    detail: `enable_shaders=${String(report.iris.enable_shaders)}`,
  });
  const packName = report.iris.shader_pack;
  const packPresent = packName !== null && report.shaderpacks.some((p) => p.name === packName);
  pre.push({
    name: "report: configured shaderpack present in shaderpacks/",
    ok: packPresent,
    detail: packName ?? "shaderPack=null",
  });
  pre.push({
    name: "report: RENDER_FORENSICS telemetry present",
    ok: report.render_forensics_records > 0,
    detail: `render_forensics_records=${report.render_forensics_records}`,
  });
  pre.push({
    name: "report: maxShadowRenderDistance in the report equals the live config",
    ok:
      report.iris.max_shadow_render_distance !== null &&
      report.iris.max_shadow_render_distance === analysis.live_max_shadow_render_distance,
    detail: `report=${report.iris.max_shadow_render_distance ?? "null"} live=${analysis.live_max_shadow_render_distance ?? "null"}`,
  });
  pre.push({
    name: "report: renderDistance in the report equals the live options.txt (when the report carries it)",
    ok:
      report.options_render_distance === null ||
      analysis.live_render_distance === null ||
      report.options_render_distance === analysis.live_render_distance,
    detail: `report=${report.options_render_distance ?? "n/a"} live=${analysis.live_render_distance ?? "n/a"}`,
  });
  pre.push({
    name: "tuning: at least one numeric-only budget proposal",
    ok: analysis.proposals.length > 0,
    detail:
      analysis.proposals.length === 0
        ? "none (current value already within the budget rule or missing data)"
        : analysis.proposals.map((p) => `${p.key}: ${p.current} -> ${p.proposed}`).join("; "),
  });

  const irisPath = path.join(instanceDir, "config", "iris.properties");
  const irisText = readTextFileOrNull(irisPath);
  const edits: FileEdit[] = [];
  if (irisText !== null) {
    const rawLines = irisText.split(/\r?\n/);
    for (const proposal of analysis.proposals) {
      if (proposal.file !== "config/iris.properties") continue;
      let found = -1;
      for (let i = 0; i < rawLines.length; i += 1) {
        const trimmed = (rawLines[i] ?? "").trim();
        if (trimmed.startsWith(`${proposal.key}=`) || trimmed.startsWith(`${proposal.key} =`)) {
          found = i;
          break;
        }
      }
      if (found < 0) continue;
      const oldLine = rawLines[found] ?? "";
      const eq = oldLine.indexOf("=");
      if (eq < 0) continue;
      const newLine = `${oldLine.slice(0, eq + 1)}${proposal.proposed}`;
      edits.push({
        key: proposal.key,
        old_value: proposal.current,
        new_value: proposal.proposed,
        line_number: found + 1,
        old_line: oldLine,
        new_line: newLine,
      });
    }
  }
  pre.push({
    name: "instance: iris.properties line found for every proposal",
    ok: analysis.proposals.length > 0 && edits.length === analysis.proposals.length,
    detail:
      irisText === null
        ? "config/iris.properties not found"
        : `${edits.length}/${analysis.proposals.length} line(s) located`,
  });

  const actions: Action[] = edits.length > 0 ? [{ type: "edit-lines", file: irisPath, edits }] : [];
  return {
    id: fix.id,
    kind: fix.kind,
    title: fix.title,
    preconditions: pre,
    applicable: pre.every((p) => p.ok),
    actions,
    notes,
    analysis,
  };
}

interface JsonNumberLine {
  index: number;
  value: number;
  old_line: string;
  new_line: string;
}

/** Locate a `"key": <number>` line in a pretty-printed JSON document (single-line edit, formatting preserved). */
function findJsonNumberLine(lines: string[], key: string, proposed: string): JsonNumberLine | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lineRe = new RegExp(`^(\\s*)"${escaped}"(\\s*:\\s*)(-?\\d+(?:\\.\\d+)?)(\\s*,?\\s*)$`);
  for (let i = 0; i < lines.length; i += 1) {
    const oldLine = lines[i] ?? "";
    const m = lineRe.exec(oldLine);
    if (m === null) continue;
    const value = Number(m[3]);
    if (!Number.isFinite(value)) continue;
    const newLine = oldLine.replace(
      new RegExp(`(^\\s*"${escaped}"\\s*:\\s*)(-?\\d+(?:\\.\\d+)?)`),
      (_all, prefix: string) => `${prefix}${proposed}`,
    );
    return { index: i, value, old_line: oldLine, new_line: newLine };
  }
  return null;
}

function planEntityShaderBudget(instanceDir: string, report: FixAuditReport, fix: RegistryFix): FixPlan {
  const analysis = analyseEntityShaderBudget(instanceDir, report);
  const pre: Precondition[] = [];
  const notes: string[] = [...analysis.notes];
  const t = analysis.triggers;

  pre.push({
    name: "report: iris enableShaders=true",
    ok: report.iris.enable_shaders === true,
    detail: `enable_shaders=${String(report.iris.enable_shaders)}`,
  });
  pre.push({
    name: "instance: config/turbofps.json exists and parses",
    ok: analysis.live.turbofps_exists && analysis.live.turbofps_parse_error === null,
    detail: analysis.live.turbofps_exists
      ? analysis.live.turbofps_parse_error === null
        ? "config/turbofps.json"
        : `parse error: ${analysis.live.turbofps_parse_error}`
      : "config/turbofps.json not found",
  });
  pre.push({
    name: "report: turbofps shadowEntityDistance equals the live config (when the report carries it)",
    ok:
      report.turbofps.shadow_entity_distance === null ||
      analysis.live.shadow_entity_distance === null ||
      report.turbofps.shadow_entity_distance === analysis.live.shadow_entity_distance,
    detail: `report=${report.turbofps.shadow_entity_distance ?? "n/a"} live=${analysis.live.shadow_entity_distance ?? "n/a"}`,
  });
  pre.push({
    name: "trigger: shader-on median fps < 60 / median ms > 16.6 OR spark entity-shader self > 5% with shadowEntityDistance > 16",
    ok: t.any,
    detail:
      `(a) ${String(t.render_forensics_below_floor)} [fps=${t.render_forensics_shader_on_median_fps ?? "n/a"}, ms=${t.render_forensics_shader_on_median_ms ?? "n/a"}]; ` +
      `(b) ${String(t.spark_trigger)} [share=${t.spark_entity_shader_share_pct ?? "n/a"}%, shadowEntityDistance=${analysis.live.shadow_entity_distance ?? "n/a"}]`,
  });
  pre.push({
    name: "tuning: at least one numeric-only budget proposal",
    ok: analysis.proposals.length > 0,
    detail:
      analysis.proposals.length === 0
        ? "none (current shadow distance already within the budget rule or missing data)"
        : analysis.proposals.map((p) => `${p.key}: ${p.current} -> ${p.proposed}`).join("; "),
  });

  const turbofpsPath = path.join(instanceDir, "config", "turbofps.json");
  const turboDoc = readTurbofpsDocument(instanceDir);
  const edits: FileEdit[] = [];
  if (turboDoc.text !== null) {
    const rawLines = turboDoc.text.split(/\r?\n/);
    for (const proposal of analysis.proposals) {
      const found = findJsonNumberLine(rawLines, proposal.key, proposal.proposed);
      if (found === null) continue;
      if (String(found.value) !== proposal.current) continue;
      edits.push({
        key: proposal.key,
        old_value: proposal.current,
        new_value: proposal.proposed,
        line_number: found.index + 1,
        old_line: found.old_line,
        new_line: found.new_line,
      });
    }
  }
  pre.push({
    name: "instance: turbofps.json line found for every proposal",
    ok: analysis.proposals.length > 0 && edits.length === analysis.proposals.length,
    detail: turboDoc.text === null ? "config/turbofps.json not found" : `${edits.length}/${analysis.proposals.length} line(s) located`,
  });

  let simulationOk = false;
  let simulationDetail = "no edits to simulate";
  if (turboDoc.text !== null && edits.length > 0 && edits.length === analysis.proposals.length) {
    try {
      const candidate = applyEditsToText(turboDoc.text, edits);
      const before: unknown = JSON.parse(stripBom(turboDoc.text));
      const after: unknown = JSON.parse(candidate);
      if (isRecord(before) && isRecord(after)) {
        const changedKeys = new Set(edits.map((e) => e.key));
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        let ok = true;
        const problems: string[] = [];
        for (const key of [...keys].sort()) {
          if (changedKeys.has(key)) {
            const proposal = analysis.proposals.find((p) => p.key === key);
            if (proposal !== undefined && String(after[key]) !== proposal.proposed) {
              ok = false;
              problems.push(`${key}=${String(after[key])} != ${proposal.proposed}`);
            }
          } else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
            ok = false;
            problems.push(`${key} changed`);
          }
        }
        simulationOk = ok;
        simulationDetail = ok
          ? `candidate JSON parses; only ${[...changedKeys].sort().join(", ")} change`
          : `candidate JSON changed unexpected keys: ${problems.join("; ")}`;
      } else {
        simulationDetail = "turbofps.json top-level JSON value is not an object";
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      simulationDetail = `simulated edit failed: ${message}`;
    }
  }
  pre.push({
    name: "instance: simulated edit parses and only changes the proposed numeric keys",
    ok: simulationOk,
    detail: simulationDetail,
  });

  const actions: Action[] = edits.length > 0 ? [{ type: "edit-lines", file: turbofpsPath, edits }] : [];
  if (fix.description !== undefined) notes.push(fix.description);
  return {
    id: fix.id,
    kind: fix.kind,
    title: fix.title,
    preconditions: pre,
    applicable: pre.every((p) => p.ok),
    actions,
    notes,
    analysis,
  };
}

function planImmersiveSeasonsBudget(instanceDir: string, report: FixAuditReport, fix: RegistryFix): FixPlan {
  const analysis = analyseImmersiveSeasonsBudget(instanceDir, report);
  const pre: Precondition[] = [];
  const notes: string[] = [...analysis.notes];
  const t = analysis.triggers;

  const modsDir = path.join(instanceDir, "mods");
  const modEntries = dirExists(modsDir) ? listDirSorted(modsDir) : [];
  const modJar = modEntries.find((n) => /^immersive_seasons[._-].*\.jar$/i.test(n));
  const modDisabled = modEntries.find((n) => /^immersive_seasons[._-].*\.jar\.disabled$/i.test(n));
  pre.push({
    name: "instance: immersive_seasons jar enabled in mods/",
    ok: modJar !== undefined,
    detail: modJar ?? (modDisabled ? `${modDisabled} is disabled; re-enable immersive_seasons first` : "no immersive_seasons jar in mods/"),
  });
  pre.push({
    name: "instance: config/immersive_seasons.json exists and parses",
    ok: analysis.live.config_exists && analysis.live.config_parse_error === null,
    detail: analysis.live.config_exists
      ? analysis.live.config_parse_error === null
        ? "config/immersive_seasons.json"
        : `parse error: ${analysis.live.config_parse_error}`
      : "config/immersive_seasons.json not found",
  });
  pre.push({
    name: "report: spark Immersive Seasons onWorldTick > 3000 ms or > 10% of tickServer",
    ok: t.any,
    detail:
      `onWorldTick=${t.spark_on_world_tick_ms ?? "n/a"} ms (> 3000: ${String(t.report_over_ms_threshold)}), ` +
      `share=${t.spark_share_of_tick_server_pct ?? "n/a"}% (> 10: ${String(t.report_over_share_threshold)}); ` +
      `getChunkBlocking=${t.spark_chunk_blocking_ms ?? "n/a"} ms, park=${t.spark_park_ms ?? "n/a"} ms`,
  });
  pre.push({
    name: "tuning: at least one numeric-only budget proposal",
    ok: analysis.proposals.length > 0,
    detail:
      analysis.proposals.length === 0
        ? "none (current chunk budget already within the budget rule or missing data)"
        : analysis.proposals.map((p) => `${p.key}: ${p.current} -> ${p.proposed}`).join("; "),
  });

  const configPath = path.join(instanceDir, "config", "immersive_seasons.json");
  const doc = readImmersiveSeasonsDocument(instanceDir);
  const edits: FileEdit[] = [];
  if (doc.text !== null) {
    const rawLines = doc.text.split(/\r?\n/);
    for (const proposal of analysis.proposals) {
      const found = findJsonNumberLine(rawLines, proposal.key, proposal.proposed);
      if (found === null) continue;
      if (String(found.value) !== proposal.current) continue;
      edits.push({
        key: proposal.key,
        old_value: proposal.current,
        new_value: proposal.proposed,
        line_number: found.index + 1,
        old_line: found.old_line,
        new_line: found.new_line,
      });
    }
  }
  pre.push({
    name: "instance: immersive_seasons.json line found for every proposal",
    ok: analysis.proposals.length > 0 && edits.length === analysis.proposals.length,
    detail: doc.text === null ? "config/immersive_seasons.json not found" : `${edits.length}/${analysis.proposals.length} line(s) located`,
  });

  let simulationOk = false;
  let simulationDetail = "no edits to simulate";
  if (doc.text !== null && edits.length > 0 && edits.length === analysis.proposals.length) {
    try {
      const candidate = applyEditsToText(doc.text, edits);
      const before: unknown = JSON.parse(stripBom(doc.text));
      const after: unknown = JSON.parse(candidate);
      if (isRecord(before) && isRecord(after)) {
        const changedKeys = new Set(edits.map((e) => e.key));
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        let ok = true;
        const problems: string[] = [];
        for (const key of [...keys].sort()) {
          if (changedKeys.has(key)) {
            const proposal = analysis.proposals.find((p) => p.key === key);
            if (proposal !== undefined && String(after[key]) !== proposal.proposed) {
              ok = false;
              problems.push(`${key}=${String(after[key])} != ${proposal.proposed}`);
            }
          } else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
            ok = false;
            problems.push(`${key} changed`);
          }
        }
        simulationOk = ok;
        simulationDetail = ok
          ? `candidate JSON parses; only ${[...changedKeys].sort().join(", ")} change`
          : `candidate JSON changed unexpected keys: ${problems.join("; ")}`;
      } else {
        simulationDetail = "immersive_seasons.json top-level JSON value is not an object";
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      simulationDetail = `simulated edit failed: ${message}`;
    }
  }
  pre.push({
    name: "instance: simulated edit parses and only changes the proposed numeric keys",
    ok: simulationOk,
    detail: simulationDetail,
  });

  const actions: Action[] = edits.length > 0 ? [{ type: "edit-lines", file: configPath, edits }] : [];
  if (fix.description !== undefined) notes.push(fix.description);
  return {
    id: fix.id,
    kind: fix.kind,
    title: fix.title,
    preconditions: pre,
    applicable: pre.every((p) => p.ok),
    actions,
    notes,
    analysis,
  };
}

function planSporePathThrottle(instanceDir: string, report: FixAuditReport, fix: RegistryFix): FixPlan {
  const pre: Precondition[] = [];
  const notes: string[] = [];

  const modsDir = path.join(instanceDir, "mods");
  const modEntries = dirExists(modsDir) ? listDirSorted(modsDir) : [];
  // The Spore mod jar is `spore_<mcver>_<ver>_neo.jar` / `spore-<ver>.jar` / `spore.jar`; this patch's own jar
  // (`spore-path-throttle-1.0.0.jar`) must never satisfy the "spore is installed" precondition.
  const isSporeJar = (n: string): boolean =>
    /^spore(\.jar$|[._-].*\.jar$)/i.test(n) && !/^spore[-_]?path[-_]?throttle/i.test(n);
  const spore = modEntries.find(isSporeJar);
  const sporeDisabled = modEntries.find((n) => /^spore(\.jar|[._-].*\.jar)\.disabled$/i.test(n) && !/^spore[-_]?path[-_]?throttle/i.test(n));
  pre.push({
    name: "instance: spore jar enabled in mods/",
    ok: spore !== undefined,
    detail: spore ?? (sporeDisabled ? `${sporeDisabled} is disabled; re-enable spore first` : "no spore jar in mods/"),
  });

  const spark = report.spark_profile?.server ?? {
    thread_total_ms: null,
    tick_server_ms: null,
    tick_server_ms_per_tick: null,
    entity_tick_ms: null,
    entity_tick_share_of_tick_server_pct: null,
    spore_subtree_self_ms: null,
    spore_pathfinding_self_ms: null,
    spore_pathfinding_share_of_entity_tick_pct: null,
  };
  const shareOk = spark.spore_pathfinding_share_of_entity_tick_pct !== null && spark.spore_pathfinding_share_of_entity_tick_pct > 10;
  const msOk = spark.spore_pathfinding_self_ms !== null && spark.spore_pathfinding_self_ms > 3000;
  pre.push({
    name: "report: spore pathfinding self-time > 10% of entity tick time or > 3000 ms in the profile",
    ok: shareOk || msOk,
    detail: `self=${spark.spore_pathfinding_self_ms ?? "n/a"} ms, share of entity tick=${spark.spore_pathfinding_share_of_entity_tick_pct ?? "n/a"}% (spark_profile files=${report.spark_profile?.files ?? 0})`,
  });

  let source: string | null = null;
  let target = "";
  let targetExisted = false;
  let targetPre: string | null = null;
  if (fix.jar_source !== undefined) {
    source = path.join(HERE, fix.jar_source);
    const exists = existsSync(source);
    pre.push({ name: "fix: built patch jar present", ok: exists, detail: source });
    if (exists) {
      const actual = fileSha(source);
      const matches = fix.jar_sha256 !== undefined && actual === fix.jar_sha256;
      pre.push({
        name: "fix: patch jar sha256 matches registry.json",
        ok: matches,
        detail: `sha256=${actual}${matches ? "" : ` registry=${fix.jar_sha256 ?? "(none)"}`}`,
      });
      const targetName = fix.jar_target_name ?? path.basename(source);
      target = path.join(modsDir, targetName);
      targetExisted = existsSync(target);
      targetPre = targetExisted ? fileSha(target) : null;
    }
  } else {
    pre.push({ name: "fix: registry jar_source", ok: false, detail: "registry entry has no jar_source" });
  }

  const actions: Action[] = [];
  if (source !== null && target.length > 0) {
    actions.push({ type: "copy-jar", source, target, target_existed: targetExisted, target_pre_sha256: targetPre });
  }
  if (fix.description !== undefined) notes.push(fix.description);
  return {
    id: fix.id,
    kind: fix.kind,
    title: fix.title,
    preconditions: pre,
    applicable: pre.every((p) => p.ok),
    actions,
    notes,
    analysis: null,
  };
}

function planFrameBudgetCompat(instanceDir: string, report: FixAuditReport, fix: RegistryFix): FixPlan {
  const pre: Precondition[] = [];
  const notes: string[] = [];

  const modsDir = path.join(instanceDir, "mods");
  const modEntries = dirExists(modsDir) ? listDirSorted(modsDir) : [];
  const required: Array<{ name: string; pattern: RegExp }> = [
    { name: "ChunkAnimator", pattern: /^chunkanimator.*\.jar$/i },
    { name: "Spatial GUI", pattern: /^spatial-gui.*\.jar$/i },
    { name: "TurboFPS", pattern: /^turbofps.*\.jar$/i },
  ];
  let requiredOk = true;
  for (const req of required) {
    const enabled = modEntries.find((n) => req.pattern.test(n));
    const disabled = modEntries.find((n) => n.endsWith(".disabled") && req.pattern.test(n.slice(0, -".disabled".length)));
    const ok = enabled !== undefined;
    if (!ok) requiredOk = false;
    pre.push({
      name: `instance: ${req.name} jar enabled in mods/`,
      ok,
      detail: enabled ?? (disabled ? `${disabled} is disabled; re-enable it first` : `no ${req.name} jar in mods/`),
    });
  }

  let source: string | null = null;
  let target = "";
  let targetExisted = false;
  let targetPre: string | null = null;
  if (fix.jar_source !== undefined) {
    source = path.join(HERE, fix.jar_source);
    const exists = existsSync(source);
    pre.push({ name: "fix: built patch jar present", ok: exists, detail: source });
    if (exists) {
      const actual = fileSha(source);
      const matches = fix.jar_sha256 !== undefined && actual === fix.jar_sha256;
      pre.push({
        name: "fix: patch jar sha256 matches registry.json",
        ok: matches,
        detail: `sha256=${actual}${matches ? "" : ` registry=${fix.jar_sha256 ?? "(none)"}`}`,
      });
      const targetName = fix.jar_target_name ?? path.basename(source);
      target = path.join(modsDir, targetName);
      targetExisted = existsSync(target);
      targetPre = targetExisted ? fileSha(target) : null;
    }
  } else {
    pre.push({ name: "fix: registry jar_source", ok: false, detail: "registry entry has no jar_source" });
  }

  if (targetExisted && targetPre !== null && fix.jar_sha256 !== undefined && targetPre === fix.jar_sha256) {
    pre.push({ name: "instance: not already installed with the same sha256", ok: false, detail: "already installed (same sha256); nothing to do" });
  }

  const actions: Action[] = [];
  if (source !== null && target.length > 0) {
    actions.push({ type: "copy-jar", source, target, target_existed: targetExisted, target_pre_sha256: targetPre });
  }
  if (fix.description !== undefined) notes.push(fix.description);
  if (!requiredOk) notes.push("one or more required target mods are not enabled; the shim is a no-op without them.");
  return {
    id: fix.id,
    kind: fix.kind,
    title: fix.title,
    preconditions: pre,
    applicable: pre.every((p) => p.ok),
    actions,
    notes,
    analysis: null,
  };
}

function isImmersiveSeasonsAnalysis(
  analysis: ShaderBudgetAnalysis | EntityShaderBudgetAnalysis | ImmersiveSeasonsAnalysis,
): analysis is ImmersiveSeasonsAnalysis {
  return "triggers" in analysis && "spark_on_world_tick_ms" in analysis.triggers;
}

function planAll(instanceDir: string, report: FixAuditReport, registry: Registry): FixPlan[] {
  const plans: FixPlan[] = [];
  for (const fix of registry.fixes) {
    if (fix.id === "depth-blit-stencil-compat") plans.push(planDepthCompat(instanceDir, report, fix));
    else if (fix.id === "shader-budget-tuning") plans.push(planShaderBudget(instanceDir, report, fix));
    else if (fix.id === "entity-shader-budget") plans.push(planEntityShaderBudget(instanceDir, report, fix));
    else if (fix.id === "spore-path-throttle") plans.push(planSporePathThrottle(instanceDir, report, fix));
    else if (fix.id === "immersive-seasons-budget") plans.push(planImmersiveSeasonsBudget(instanceDir, report, fix));
    else if (fix.id === "frame-budget-compat") plans.push(planFrameBudgetCompat(instanceDir, report, fix));
    else if (fix.kind === "jar-install" && fix.jar_source !== undefined) plans.push(planGenericJarInstall(instanceDir, fix));
    else if (fix.kind === "config-tuning" && fix.config_edit !== undefined) plans.push(planGenericConfigNumeric(instanceDir, fix));
    else {
      plans.push({
        id: fix.id,
        kind: fix.kind,
        title: fix.title,
        preconditions: [{ name: "registry: known fix id", ok: false, detail: `no planner for ${fix.id}` }],
        applicable: false,
        actions: [],
        notes: [],
        analysis: null,
      });
    }
  }
  return plans;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function printPlan(plan: FixPlan, index: number, total: number): void {
  console.log(`[${index + 1}/${total}] ${plan.id} — ${plan.title}`);
  for (const p of plan.preconditions) {
    console.log(`    [${p.ok ? "ok" : "FAIL"}] ${p.name}: ${p.detail}`);
  }
  console.log(`    status: ${plan.applicable ? "APPLICABLE" : "REFUSED (preconditions not met)"}`);
  if (plan.applicable && plan.actions.length > 0) {
    console.log("    planned actions:");
    for (const action of plan.actions) {
      if (action.type === "copy-jar") {
        console.log(`      copy-jar: ${action.source}`);
        console.log(`        -> ${action.target}`);
        console.log(
          action.target_existed
            ? `        target exists (sha256=${action.target_pre_sha256 ?? "?"}); backup (on --apply): <target>.bak.<UTC>`
            : "        target does not exist (new file; no backup needed)",
        );
      } else {
        console.log(`      edit-lines: ${action.file}`);
        for (const e of action.edits) {
          console.log(`        line ${e.line_number}: - ${e.old_line}`);
          console.log(`        line ${e.line_number}: + ${e.new_line}`);
        }
        console.log(`        backup (on --apply): <file>.bak.<UTC>`);
      }
    }
  }
  if (plan.analysis !== null) {
    const a = plan.analysis;
    const byClass = { premise: 0, budget: 0, presentation: 0 };
    for (const c of a.classifications) byClass[c.classification] += 1;
    console.log(
      `    key classifications: ${a.classifications.length} key(s) — premise=${byClass.premise}, budget=${byClass.budget}, presentation=${byClass.presentation}; changed=${a.proposals.length}`,
    );
    if ("render_timing" in a) {
      const on = a.render_timing.frames.shader_on;
      const off = a.render_timing.frames.shader_off;
      console.log(
        `    render timing: shader-on median fps=${on?.median_fps ?? "n/a"} (windows=${on?.windows ?? 0}), shader-off median fps=${off?.median_fps ?? "n/a"} (windows=${off?.windows ?? 0}), script versions=[${a.render_timing.script_versions.join(",")}]`,
      );
    } else if (isImmersiveSeasonsAnalysis(a)) {
      const t = a.triggers;
      console.log(
        `    immersive-seasons-budget triggers: spark onWorldTick=${t.spark_on_world_tick_ms ?? "n/a"} ms (> 3000: ${String(t.report_over_ms_threshold)}), share=${t.spark_share_of_tick_server_pct ?? "n/a"}% of tickServer (> 10: ${String(t.report_over_share_threshold)}); getChunkBlocking=${t.spark_chunk_blocking_ms ?? "n/a"} ms, park=${t.spark_park_ms ?? "n/a"} ms`,
      );
    } else {
      const t = a.triggers;
      console.log(
        `    entity-shader-budget triggers: (a) shader-on median fps=${t.render_forensics_shader_on_median_fps ?? "n/a"}, median ms=${t.render_forensics_shader_on_median_ms ?? "n/a"} => ${String(t.render_forensics_below_floor)}; (b) spark entity-shader share=${t.spark_entity_shader_share_pct ?? "n/a"}%, shadowEntityDistance=${a.live.shadow_entity_distance ?? "n/a"} => ${String(t.spark_trigger)}`,
      );
    }
    for (const p of a.proposals) console.log(`    rationale: ${p.rationale}`);
  }
  for (const note of plan.notes) console.log(`    note: ${note}`);
  console.log("");
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function loadState(statePath: string): StateFile {
  const text = readTextFileOrNull(statePath);
  if (text === null) return { schema_version: "1.0.0", applied: [], history: [] };
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`state file is not an object: ${statePath}`);
  const applied: AppliedEntry[] = [];
  if (Array.isArray(parsed.applied)) {
    for (const raw of parsed.applied) {
      if (!isRecord(raw)) continue;
      if (
        typeof raw.fix_id === "string" &&
        typeof raw.applied_at === "string" &&
        typeof raw.target === "string" &&
        (raw.action === "added" || raw.action === "replaced" || raw.action === "edited") &&
        typeof raw.post_sha256 === "string"
      ) {
        applied.push({
          fix_id: raw.fix_id,
          applied_at: raw.applied_at,
          target: raw.target,
          action: raw.action,
          backup: typeof raw.backup === "string" ? raw.backup : null,
          pre_sha256: typeof raw.pre_sha256 === "string" ? raw.pre_sha256 : null,
          post_sha256: raw.post_sha256,
        });
      }
    }
  }
  const history: HistoryEntry[] = [];
  if (Array.isArray(parsed.history)) {
    for (const raw of parsed.history) {
      if (!isRecord(raw)) continue;
      history.push({
        fix_id: typeof raw.fix_id === "string" ? raw.fix_id : "",
        reverted_at: typeof raw.reverted_at === "string" ? raw.reverted_at : "",
        target: typeof raw.target === "string" ? raw.target : "",
        action: typeof raw.action === "string" ? raw.action : "",
        backup: typeof raw.backup === "string" ? raw.backup : null,
        restored_sha256: typeof raw.restored_sha256 === "string" ? raw.restored_sha256 : null,
      });
    }
  }
  return { schema_version: "1.0.0", applied, history };
}

function saveState(statePath: string, state: StateFile): void {
  mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8" });
  renameSync(tmp, statePath);
}

/** A backup path that does not exist yet: `<target>.bak.<UTC-with-millis>`; never overwrite an earlier backup. */
function uniqueBackupPath(target: string, when: Date): string {
  const base = `${target}.bak.${utcStamp(when)}`;
  if (!existsSync(base)) return base;
  for (let n = 1; n < 1000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error(`could not find a free backup name for ${target}`);
}

// ---------------------------------------------------------------------------
// Apply / revert
// ---------------------------------------------------------------------------

function applyEditsToText(text: string, edits: FileEdit[]): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const hadTrailing = text.endsWith("\n");
  const lines = text.split(/\r?\n/);
  if (hadTrailing && lines[lines.length - 1] === "") lines.pop();
  for (const edit of edits) {
    const idx = edit.line_number - 1;
    if (lines[idx] !== edit.old_line) {
      throw new Error(`line ${edit.line_number} changed since planning: expected ${JSON.stringify(edit.old_line)}`);
    }
    lines[idx] = edit.new_line;
  }
  return `${lines.join(eol)}${hadTrailing ? eol : ""}`;
}

function runApply(plans: FixPlan[], statePath: string): number {
  const state = loadState(statePath);
  let appliedCount = 0;
  let refusedCount = 0;
  for (const plan of plans) {
    if (!plan.applicable) {
      refusedCount += 1;
      console.log(`REFUSED ${plan.id} (preconditions not met); nothing applied for this fix.`);
      continue;
    }
    for (const action of plan.actions) {
      // Each action is recorded in state.json immediately after it happens (atomic tmp+rename),
      // so a later failure or a crash never leaves an earlier mutation unrevertable.
      const now = new Date();
      if (action.type === "copy-jar") {
        if (existsSync(action.target)) {
          const pre = fileSha(action.target);
          const backup = uniqueBackupPath(action.target, now);
          copyFileSync(action.target, backup);
          if (fileSha(backup) !== pre) throw new Error(`backup verification failed: ${backup}`);
          copyFileSync(action.source, action.target);
          const post = fileSha(action.target);
          state.applied.push({ fix_id: plan.id, applied_at: now.toISOString(), target: action.target, action: "replaced", backup, pre_sha256: pre, post_sha256: post });
          saveState(statePath, state);
          console.log(`APPLIED ${plan.id}: replaced ${action.target}`);
          console.log(`  backup=${backup} pre_sha256=${pre} post_sha256=${post}`);
        } else {
          mkdirSync(path.dirname(action.target), { recursive: true });
          copyFileSync(action.source, action.target);
          const post = fileSha(action.target);
          state.applied.push({ fix_id: plan.id, applied_at: now.toISOString(), target: action.target, action: "added", backup: null, pre_sha256: null, post_sha256: post });
          saveState(statePath, state);
          console.log(`APPLIED ${plan.id}: added ${action.target}`);
          console.log(`  post_sha256=${post}`);
        }
        appliedCount += 1;
      } else {
        const text = readTextFileOrNull(action.file);
        if (text === null) throw new Error(`file missing: ${action.file}`);
        const pre = fileSha(action.file);
        const newText = applyEditsToText(text, action.edits);
        const backup = uniqueBackupPath(action.file, now);
        copyFileSync(action.file, backup);
        if (fileSha(backup) !== pre) throw new Error(`backup verification failed: ${backup}`);
        writeFileSync(action.file, newText, { encoding: "utf8" });
        const post = fileSha(action.file);
        state.applied.push({ fix_id: plan.id, applied_at: now.toISOString(), target: action.file, action: "edited", backup, pre_sha256: pre, post_sha256: post });
        saveState(statePath, state);
        console.log(`APPLIED ${plan.id}: edited ${action.file}`);
        for (const e of action.edits) {
          console.log(`  line ${e.line_number}: - ${e.old_line}`);
          console.log(`  line ${e.line_number}: + ${e.new_line}`);
        }
        console.log(`  backup=${backup} pre_sha256=${pre} post_sha256=${post}`);
        appliedCount += 1;
      }
    }
  }
  if (appliedCount > 0) saveState(statePath, state);
  console.log(`\nApplied ${appliedCount} action(s); refused ${refusedCount} fix(es). State: ${statePath}`);
  if (appliedCount === 0) {
    console.error("Nothing was applied (no fix had its preconditions verified).");
    return 3;
  }
  return 0;
}

function runRevert(statePath: string): number {
  const state = loadState(statePath);
  if (state.applied.length === 0) {
    console.log("Nothing to revert (state.json has no applied entries).");
    return 0;
  }
  let failed = false;
  while (state.applied.length > 0) {
    const entry = state.applied[state.applied.length - 1];
    if (entry === undefined) break;
    try {
      if (entry.action === "added") {
        if (!existsSync(entry.target)) throw new Error(`added file missing: ${entry.target}`);
        const sha = fileSha(entry.target);
        if (sha !== entry.post_sha256) throw new Error(`refusing to remove ${entry.target}: sha256 ${sha} != recorded post ${entry.post_sha256}`);
        unlinkSync(entry.target);
        state.applied.pop();
        state.history.push({ fix_id: entry.fix_id, reverted_at: new Date().toISOString(), target: entry.target, action: entry.action, backup: entry.backup, restored_sha256: null });
        saveState(statePath, state);
        console.log(`REVERTED ${entry.fix_id}: removed added file ${entry.target} (sha256=${sha})`);
      } else {
        if (!existsSync(entry.target)) throw new Error(`target missing: ${entry.target}`);
        const currentSha = fileSha(entry.target);
        if (currentSha !== entry.post_sha256) {
          throw new Error(`refusing to restore ${entry.target}: current sha256 ${currentSha} != recorded post ${entry.post_sha256} (file changed after apply)`);
        }
        if (entry.backup === null || !existsSync(entry.backup)) throw new Error(`backup missing for ${entry.target}: ${entry.backup ?? "(null)"}`);
        const backupSha = fileSha(entry.backup);
        if (backupSha !== entry.pre_sha256) throw new Error(`backup sha256 ${backupSha} != recorded pre ${entry.pre_sha256 ?? "(null)"}`);
        copyFileSync(entry.backup, entry.target);
        const restored = fileSha(entry.target);
        if (restored !== entry.pre_sha256) throw new Error(`restored sha256 ${restored} != recorded pre ${entry.pre_sha256 ?? "(null)"}`);
        state.applied.pop();
        state.history.push({ fix_id: entry.fix_id, reverted_at: new Date().toISOString(), target: entry.target, action: entry.action, backup: entry.backup, restored_sha256: restored });
        saveState(statePath, state);
        console.log(`REVERTED ${entry.fix_id}: restored ${entry.target} from ${entry.backup} (sha256=${restored})`);
      }
    } catch (error) {
      failed = true;
      const message = error instanceof Error ? error.message : String(error);
      console.error(`REVERT FAILED for ${entry.fix_id} (${entry.target}): ${message}`);
      break;
    }
  }
  saveState(statePath, state);
  console.log(`\nState: ${statePath} (remaining applied entries: ${state.applied.length})`);
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(argv: string[]): number {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  if (options.error !== null) {
    process.stderr.write(`Error: ${options.error}\n\n${usage()}\n`);
    return 2;
  }
  if (options.revert) {
    try {
      return runRevert(options.statePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Error: ${message}\n`);
      return 1;
    }
  }
  if (options.auditReport === null) {
    process.stderr.write(`Error: --audit-report is required for dry-run/apply\n\n${usage()}\n`);
    return 2;
  }

  let report: FixAuditReport;
  try {
    report = loadFixAuditReport(path.resolve(options.auditReport));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    return 1;
  }
  if (!dirExists(report.instance_path)) {
    process.stderr.write(`Error: instance path from audit report not found: ${report.instance_path}\n`);
    return 1;
  }

  let registry: Registry;
  try {
    registry = loadRegistry(path.resolve(options.localDir));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    return 1;
  }

  const plans = planAll(report.instance_path, report, registry);
  const mode = options.apply ? "apply" : "dry-run";
  console.log(`fixes-and-resolutions — ${mode}${options.apply ? "" : " (no files changed)"}`);
  console.log(`audit report: ${path.resolve(options.auditReport)} (schema ${report.schema_version})`);
  console.log(`instance: ${report.instance_path}`);
  console.log("");

  for (let i = 0; i < plans.length; i += 1) {
    const plan = plans[i];
    if (plan === undefined) continue;
    printPlan(plan, i, plans.length);
  }
  const applicable = plans.filter((p) => p.applicable).length;
  const refused = plans.length - applicable;
  console.log(`Summary: ${applicable} applicable, ${refused} refused.`);

  if (!options.apply) {
    console.log("Dry-run: nothing was written. Re-run with --apply to execute the applicable fixes.");
    return 0;
  }
  try {
    return runApply(plans, options.statePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: apply failed: ${message}\n`);
    return 1;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
}
