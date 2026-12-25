import path from "node:path";
import { isRecord, readTextFileOrNull, stripBom } from "../../src/lib/util.ts";
import type { FixAuditReport } from "../lib/audit_report.ts";
import { analyseShaderBudget, classifyTurbofpsKeys } from "./shader-budget-tuning.ts";
import type { BudgetClassification } from "./shader-budget-tuning.ts";

/**
 * Entity-shader budget resolver (Level 1, numeric-only; read-only analysis — the CLI mutates).
 *
 * Grounding: orthogonal-engineering docs/methodology/DETERMINISTIC_AGENT_VERIFICATION.md
 * section 2 (Premise vs. Budget): a performance mandate reaches numeric budget keys only;
 * boolean/structural premise keys (shadowCulling, entityCulling, enableShaders, SHADOW_CASTING,
 * shaderpack toggles) are never flipped by this module. TurboFPS' shadowEntityDistance /
 * shadowBlockEntityDistance bound how far shadow geometry for entities / block entities is
 * submitted to the shadow pass; they are numeric budgets.
 *
 * Triggers (OR):
 *   (a) RENDER_FORENSICS shader-on median FPS < 60 or median frame ms > 16.6 (logs/latest.log), or
 *   (b) spark profile summary: NormalHelper#computeFaceNormal + BufferBuilder#addVertex self
 *       time > 5 % of the Render thread AND shadowEntityDistance > 16.
 *
 * Action: shadowEntityDistance -> 16 (was > 16), shadowBlockEntityDistance -> 12 (was > 12).
 */

export const ENTITY_SHADER_BUDGET_FIX_ID = "entity-shader-budget";
export const SHADOW_ENTITY_DISTANCE_BUDGET = 16;
export const SHADOW_BLOCK_ENTITY_DISTANCE_BUDGET = 12;
export const SHADER_ON_FPS_FLOOR = 60;
export const SHADER_ON_FRAME_MS_CEILING = 16.6;
export const SPARK_ENTITY_SHADER_SHARE_PCT_THRESHOLD = 5;

export interface EntityShaderBudgetLive {
  turbofps_exists: boolean;
  turbofps_parse_error: string | null;
  shadow_entity_distance: number | null;
  shadow_block_entity_distance: number | null;
}

export interface EntityShaderBudgetTriggers {
  render_forensics_shader_on_median_fps: number | null;
  render_forensics_shader_on_median_ms: number | null;
  render_forensics_below_floor: boolean;
  spark_entity_shader_share_pct: number | null;
  spark_entity_shader_over_threshold: boolean;
  shadow_entity_distance_over_budget: boolean;
  spark_trigger: boolean;
  any: boolean;
}

export interface EntityShaderBudgetProposal {
  fix_id: string;
  file: string;
  key: string;
  current: string;
  proposed: string;
  rationale: string;
}

export interface EntityShaderBudgetAnalysis {
  notes: string[];
  live: EntityShaderBudgetLive;
  triggers: EntityShaderBudgetTriggers;
  classifications: BudgetClassification[];
  proposals: EntityShaderBudgetProposal[];
}

export interface TurbofpsDocument {
  exists: boolean;
  text: string | null;
  values: Record<string, unknown> | null;
  parse_error: string | null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readTurbofpsDocument(instanceDir: string): TurbofpsDocument {
  const text = readTextFileOrNull(path.join(instanceDir, "config", "turbofps.json"));
  if (text === null) return { exists: false, text: null, values: null, parse_error: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { exists: true, text, values: null, parse_error: message };
  }
  if (!isRecord(parsed)) {
    return { exists: true, text, values: null, parse_error: "top-level JSON value is not an object" };
  }
  return { exists: true, text, values: parsed, parse_error: null };
}

export function analyseEntityShaderBudget(instanceDir: string, report?: FixAuditReport): EntityShaderBudgetAnalysis {
  const notes: string[] = [];
  const turbo = readTurbofpsDocument(instanceDir);
  const shadowEntityDistance = numberOrNull(turbo.values?.["shadowEntityDistance"]);
  const shadowBlockEntityDistance = numberOrNull(turbo.values?.["shadowBlockEntityDistance"]);

  if (!turbo.exists) notes.push("config/turbofps.json not found.");
  if (turbo.parse_error !== null) notes.push(`config/turbofps.json parse error: ${turbo.parse_error}`);

  const timing = analyseShaderBudget(instanceDir, report);
  const shaderOn = timing.render_timing.frames.shader_on;
  const medianFps = shaderOn?.median_fps ?? null;
  const medianMs = shaderOn?.median_ms ?? null;
  const belowFloor =
    shaderOn !== null &&
    ((medianFps !== null && medianFps < SHADER_ON_FPS_FLOOR) ||
      (medianMs !== null && medianMs > SHADER_ON_FRAME_MS_CEILING));
  if (shaderOn === null) {
    notes.push("No RENDER_FORENSICS shader-on FRAME windows in logs/latest.log; trigger (a) unavailable.");
  }

  const sparkShare = report?.spark_profile.render.entity_shader_share_pct ?? null;
  const sparkOverThreshold = sparkShare !== null && sparkShare > SPARK_ENTITY_SHADER_SHARE_PCT_THRESHOLD;
  const shadowOverBudget = shadowEntityDistance !== null && shadowEntityDistance > SHADOW_ENTITY_DISTANCE_BUDGET;
  if (report === undefined) {
    notes.push("No audit report passed; spark profile trigger (b) unavailable.");
  } else if (report.spark_profile.files === 0 || sparkShare === null) {
    notes.push(
      "audit report carries no spark_profile_summary Render metrics (run the audit with --profile <file.sparkprofile> or place *.sparkprofile in config/spark/); trigger (b) unavailable.",
    );
  }
  const sparkTrigger = sparkOverThreshold && shadowOverBudget;
  const any = belowFloor || sparkTrigger;

  const triggerText =
    `trigger (a) RENDER_FORENSICS shader-on median fps=${medianFps ?? "n/a"} (< ${SHADER_ON_FPS_FLOOR}) / median ms=${medianMs ?? "n/a"} (> ${SHADER_ON_FRAME_MS_CEILING}) => ${String(belowFloor)}; ` +
    `trigger (b) spark entity-shader self share=${sparkShare ?? "n/a"}% (> ${SPARK_ENTITY_SHADER_SHARE_PCT_THRESHOLD}%) and shadowEntityDistance=${shadowEntityDistance ?? "n/a"} (> ${SHADOW_ENTITY_DISTANCE_BUDGET}) => ${String(sparkTrigger)}`;

  const proposals: EntityShaderBudgetProposal[] = [];
  if (shadowEntityDistance !== null && shadowEntityDistance > SHADOW_ENTITY_DISTANCE_BUDGET) {
    proposals.push({
      fix_id: ENTITY_SHADER_BUDGET_FIX_ID,
      file: "config/turbofps.json",
      key: "shadowEntityDistance",
      current: String(shadowEntityDistance),
      proposed: String(SHADOW_ENTITY_DISTANCE_BUDGET),
      rationale:
        `shadowEntityDistance is a numeric budget (TurboFPS shadow entity culling distance). ${triggerText}. ` +
        `New value = ${SHADOW_ENTITY_DISTANCE_BUDGET} (budget floor). shadowCulling, entityCulling, shadowBlockEntityDistance and all shaderpack toggles stay unchanged.`,
    });
  } else if (shadowEntityDistance !== null) {
    notes.push(
      `shadowEntityDistance=${shadowEntityDistance} already at or below the ${SHADOW_ENTITY_DISTANCE_BUDGET} budget; no change proposed.`,
    );
  }
  if (shadowBlockEntityDistance !== null && shadowBlockEntityDistance > SHADOW_BLOCK_ENTITY_DISTANCE_BUDGET) {
    proposals.push({
      fix_id: ENTITY_SHADER_BUDGET_FIX_ID,
      file: "config/turbofps.json",
      key: "shadowBlockEntityDistance",
      current: String(shadowBlockEntityDistance),
      proposed: String(SHADOW_BLOCK_ENTITY_DISTANCE_BUDGET),
      rationale:
        `shadowBlockEntityDistance is a numeric budget (TurboFPS shadow block-entity culling distance). ${triggerText}. ` +
        `New value = ${SHADOW_BLOCK_ENTITY_DISTANCE_BUDGET} for the same shadow-entity workload. Culling toggles stay unchanged.`,
    });
  } else if (shadowBlockEntityDistance !== null) {
    notes.push(
      `shadowBlockEntityDistance=${shadowBlockEntityDistance} already at or below the ${SHADOW_BLOCK_ENTITY_DISTANCE_BUDGET} budget; no change proposed.`,
    );
  }

  const classifications = turbo.text === null ? [] : classifyTurbofpsKeys(turbo.text);
  for (const classification of classifications) {
    const proposal = proposals.find((p) => p.key === classification.key);
    if (proposal === undefined) continue;
    classification.changed = true;
    classification.note = `numeric budget key: ${proposal.current} -> ${proposal.proposed} (Level 1 budget step; every other key unchanged)`;
  }
  classifications.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  return {
    notes,
    live: {
      turbofps_exists: turbo.exists,
      turbofps_parse_error: turbo.parse_error,
      shadow_entity_distance: shadowEntityDistance,
      shadow_block_entity_distance: shadowBlockEntityDistance,
    },
    triggers: {
      render_forensics_shader_on_median_fps: medianFps,
      render_forensics_shader_on_median_ms: medianMs,
      render_forensics_below_floor: belowFloor,
      spark_entity_shader_share_pct: sparkShare,
      spark_entity_shader_over_threshold: sparkOverThreshold,
      shadow_entity_distance_over_budget: shadowOverBudget,
      spark_trigger: sparkTrigger,
      any,
    },
    classifications,
    proposals,
  };
}
