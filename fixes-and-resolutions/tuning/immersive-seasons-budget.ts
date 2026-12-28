import path from "node:path";
import { isRecord, readTextFileOrNull, stripBom } from "../../src/lib/util.ts";
import type { FixAuditReport } from "../lib/audit_report.ts";
import type { BudgetClassification } from "./shader-budget-tuning.ts";

/**
 * Immersive Seasons per-tick chunk budget (Level 1, numeric-only; read-only analysis — the CLI mutates).
 *
 * Grounding (spark profile config/spark/profile-2026-12-27_20.20.29.sparkprofile, server thread):
 *   ImmersiveSeasonsEvents#onWorldTick 16,768 ms = 32.6 % of tickServer (92.13 ms/tick) — the
 *   single largest subtree. 14,828 ms of it is ServerChunkCache#getChunkBlocking (12,980 ms
 *   parked in Unsafe#park) reached through Logic#checkAndUpdateBlock -> Utils#setBlock ->
 *   Level#setBlock(flags 3) -> markAndNotifyBlock -> updateNeighborsAt -> CollectingNeighborUpdater
 *   -> Level#getBlockState -> getChunk. The mod's own guard checks ServerLevel.hasChunk(x,z) for
 *   the chunk and its four DIAGONAL corners only (bytecode offsets 82..158 of onWorldTick), so a
 *   setBlock on a chunk-edge column reads a cardinal neighbour chunk that is below FULL status and
 *   the server thread blocks on the chunk load.
 *
 * The mod's onWorldTick loop (bytecode offsets 53..205) processes up to
 *   min(Queue.size(), maxChunksToProcessPerTick) chunks per tick, and breaks after
 *   i >= minChunksToProcessPerTick once MinecraftServer.haveTime() is false. Defaults
 *   (ConfigurationData <init>): min=1, max=10. Both keys are numeric per-tick budgets.
 *
 * Trigger: spark profile summary (audit-report.json) Immersive Seasons onWorldTick
 *   > 3000 ms or > 10 % of tickServer.
 * Action:  maxChunksToProcessPerTick -> 2 (from > 2), minChunksToProcessPerTick -> 0 (from > 0).
 *   No boolean/premise key (snowUnderLeaves, recalculateLoadedChunks, strictReplacement, blacklists)
 *   is touched; the config is re-read on the next launch (ImmersiveSeasons.init -> Configuration.load).
 */

export const IMMERSIVE_SEASONS_BUDGET_FIX_ID = "immersive-seasons-budget";
export const IMMERSIVE_SEASONS_MAX_CHUNKS_BUDGET = 2;
export const IMMERSIVE_SEASONS_MIN_CHUNKS_BUDGET = 0;
export const IMMERSIVE_SEASONS_MS_THRESHOLD = 3000;
export const IMMERSIVE_SEASONS_SHARE_PCT_THRESHOLD = 10;

export interface ImmersiveSeasonsLive {
  config_exists: boolean;
  config_parse_error: string | null;
  max_chunks_to_process_per_tick: number | null;
  min_chunks_to_process_per_tick: number | null;
}

export interface ImmersiveSeasonsTriggers {
  spark_on_world_tick_ms: number | null;
  spark_share_of_tick_server_pct: number | null;
  spark_chunk_blocking_ms: number | null;
  spark_park_ms: number | null;
  report_over_ms_threshold: boolean;
  report_over_share_threshold: boolean;
  any: boolean;
}

export interface ImmersiveSeasonsProposal {
  fix_id: string;
  file: string;
  key: string;
  current: string;
  proposed: string;
  rationale: string;
}

export interface ImmersiveSeasonsAnalysis {
  notes: string[];
  live: ImmersiveSeasonsLive;
  triggers: ImmersiveSeasonsTriggers;
  classifications: BudgetClassification[];
  proposals: ImmersiveSeasonsProposal[];
}

export interface ImmersiveSeasonsDocument {
  exists: boolean;
  text: string | null;
  values: Record<string, unknown> | null;
  parse_error: string | null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readImmersiveSeasonsDocument(instanceDir: string): ImmersiveSeasonsDocument {
  const text = readTextFileOrNull(path.join(instanceDir, "config", "immersive_seasons.json"));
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

export function classifyImmersiveSeasonsKeys(text: string): BudgetClassification[] {
  const classifications: BudgetClassification[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch {
    return classifications;
  }
  if (!isRecord(parsed)) return classifications;
  const file = "config/immersive_seasons.json";
  for (const key of Object.keys(parsed).sort()) {
    const value = parsed[key];
    if (typeof value === "boolean") {
      classifications.push({
        file,
        key,
        value: String(value),
        classification: "premise",
        changed: false,
        note: "feature toggle: not changed (premise)",
      });
    } else if (typeof value === "number") {
      classifications.push({
        file,
        key,
        value: String(value),
        classification: "budget",
        changed: false,
        note: "numeric budget/threshold; observed only unless proposed below",
      });
    } else if (Array.isArray(value)) {
      classifications.push({
        file,
        key,
        value: `[${String(value.length)} item(s)]`,
        classification: "premise",
        changed: false,
        note: "list content (blacklist): not changed (premise)",
      });
    } else {
      classifications.push({
        file,
        key,
        value: String(value),
        classification: "presentation",
        changed: false,
        note: "unclassified JSON value: not changed",
      });
    }
  }
  return classifications;
}

export function analyseImmersiveSeasonsBudget(instanceDir: string, report?: FixAuditReport): ImmersiveSeasonsAnalysis {
  const notes: string[] = [];
  const doc = readImmersiveSeasonsDocument(instanceDir);
  const maxChunks = numberOrNull(doc.values?.["maxChunksToProcessPerTick"]);
  const minChunks = numberOrNull(doc.values?.["minChunksToProcessPerTick"]);

  if (!doc.exists) notes.push("config/immersive_seasons.json not found.");
  if (doc.parse_error !== null) notes.push(`config/immersive_seasons.json parse error: ${doc.parse_error}`);

  const server = report?.spark_profile?.server ?? null;
  const onWorldTick = server?.immersive_seasons_on_world_tick_ms ?? null;
  const share = server?.immersive_seasons_share_of_tick_server_pct ?? null;
  const blocking = server?.immersive_seasons_chunk_blocking_ms ?? null;
  const park = server?.immersive_seasons_park_ms ?? null;

  if (report === undefined || (report.spark_profile?.files ?? 0) === 0 || onWorldTick === null) {
    notes.push(
      "audit report carries no spark_profile_summary Immersive Seasons metrics (run the audit with --profile <file.sparkprofile> or place *.sparkprofile in config/spark/); trigger unavailable.",
    );
  }

  const overMs = onWorldTick !== null && onWorldTick > IMMERSIVE_SEASONS_MS_THRESHOLD;
  const overShare = share !== null && share > IMMERSIVE_SEASONS_SHARE_PCT_THRESHOLD;
  const any = overMs || overShare;

  const triggerText =
    `spark ImmersiveSeasons onWorldTick=${onWorldTick ?? "n/a"} ms (> ${IMMERSIVE_SEASONS_MS_THRESHOLD} ms: ${String(overMs)}), ` +
    `share=${share ?? "n/a"}% of tickServer (> ${IMMERSIVE_SEASONS_SHARE_PCT_THRESHOLD}%: ${String(overShare)}); ` +
    `getChunkBlocking=${blocking ?? "n/a"} ms, park=${park ?? "n/a"} ms`;

  const proposals: ImmersiveSeasonsProposal[] = [];
  if (maxChunks !== null && maxChunks > IMMERSIVE_SEASONS_MAX_CHUNKS_BUDGET) {
    proposals.push({
      fix_id: IMMERSIVE_SEASONS_BUDGET_FIX_ID,
      file: "config/immersive_seasons.json",
      key: "maxChunksToProcessPerTick",
      current: String(maxChunks),
      proposed: String(IMMERSIVE_SEASONS_MAX_CHUNKS_BUDGET),
      rationale:
        `maxChunksToProcessPerTick is a numeric per-tick budget (ImmersiveSeasonsEvents.onWorldTick loop bound: ` +
        `min(Queue.size(), maxChunksToProcessPerTick) chunks per tick). ${triggerText}. ` +
        `New value = ${IMMERSIVE_SEASONS_MAX_CHUNKS_BUDGET}. No boolean/feature key is changed.`,
    });
  } else if (maxChunks !== null) {
    notes.push(
      `maxChunksToProcessPerTick=${maxChunks} already at or below the ${IMMERSIVE_SEASONS_MAX_CHUNKS_BUDGET} budget; no change proposed.`,
    );
  }
  if (minChunks !== null && minChunks > IMMERSIVE_SEASONS_MIN_CHUNKS_BUDGET) {
    proposals.push({
      fix_id: IMMERSIVE_SEASONS_BUDGET_FIX_ID,
      file: "config/immersive_seasons.json",
      key: "minChunksToProcessPerTick",
      current: String(minChunks),
      proposed: String(IMMERSIVE_SEASONS_MIN_CHUNKS_BUDGET),
      rationale:
        `minChunksToProcessPerTick is a numeric per-tick budget: when MinecraftServer.haveTime() is false the loop ` +
        `still processes i >= minChunksToProcessPerTick chunks (bytecode offsets 180-199), i.e. min+1 chunks. ` +
        `${triggerText}. New value = ${IMMERSIVE_SEASONS_MIN_CHUNKS_BUDGET} (the loop stops after the first chunk when the tick is out of time).`,
    });
  } else if (minChunks !== null) {
    notes.push(
      `minChunksToProcessPerTick=${minChunks} already at or below the ${IMMERSIVE_SEASONS_MIN_CHUNKS_BUDGET} budget; no change proposed.`,
    );
  }

  const classifications = doc.text === null ? [] : classifyImmersiveSeasonsKeys(doc.text);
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
      config_exists: doc.exists,
      config_parse_error: doc.parse_error,
      max_chunks_to_process_per_tick: maxChunks,
      min_chunks_to_process_per_tick: minChunks,
    },
    triggers: {
      spark_on_world_tick_ms: onWorldTick,
      spark_share_of_tick_server_pct: share,
      spark_chunk_blocking_ms: blocking,
      spark_park_ms: park,
      report_over_ms_threshold: overMs,
      report_over_share_threshold: overShare,
      any,
    },
    classifications,
    proposals,
  };
}
