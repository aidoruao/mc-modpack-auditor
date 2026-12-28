import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyseImmersiveSeasonsBudget } from "../fixes-and-resolutions/tuning/immersive-seasons-budget.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "fixes-and-resolutions", "apply_resolutions.ts");

// The live config shape (config/immersive_seasons.json, 2026-12-27); the two numbers the
// Level-1 budget step touches are maxChunksToProcessPerTick (10) and minChunksToProcessPerTick (1).
const IMMERSIVE_SEASONS = `{
  "minChunksToProcessPerTick": 1,
  "maxChunksToProcessPerTick": 10,
  "maxUnsimulatedChunksToUpdatePerTick": 2,
  "unsimulatedChunkUpdateThreshold": 0.05,
  "recalculateLoadedChunks": false,
  "snowUnderLeaves": true,
  "strictReplacement": false,
  "isBiomeBlacklist": true,
  "biomeBlacklist": [],
  "isBlockBlacklist": true,
  "blockBlacklist": []
}
`;

interface Fixture {
  instance: string;
  report: string;
  state: string;
}

function sha(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function makeFixture(options: { onWorldTickMs?: number | null; share?: number | null; jar?: string | false } = {}): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-auditor-seasons-"));
  const instance = path.join(root, "instance");
  mkdirSync(path.join(instance, "config"), { recursive: true });
  mkdirSync(path.join(instance, "logs"), { recursive: true });
  mkdirSync(path.join(instance, "mods"), { recursive: true });
  writeFileSync(path.join(instance, "config", "immersive_seasons.json"), IMMERSIVE_SEASONS);
  writeFileSync(path.join(instance, "logs", "latest.log"), "");
  const jar = options.jar === undefined ? "immersive_seasons-neoforge-3.0.9-1.21.1.jar" : options.jar;
  if (jar !== false) writeFileSync(path.join(instance, "mods", jar), "seasons");

  const onWorldTick = options.onWorldTickMs === undefined ? 16768 : options.onWorldTickMs;
  const share = options.share === undefined ? 32.61 : options.share;
  const report = {
    schema_version: "1.7.0",
    instance: { path: instance, name: "instance" },
    shader_pipeline: {
      iris: { path: "config/iris.properties", exists: false, enable_shaders: false, shader_pack: null, max_shadow_render_distance: null },
      shaderpacks: { packs: [] },
      options: { values: {} },
      gl_errors: { total: 0, by_message: {} },
      render_forensics_records: 0,
      render_hooks: { depth_blit_candidates: [] },
    },
    spark_auditor: {
      spark_profile_summary: {
        files: [{}],
        metrics: {
          server: {
            thread_total_ms: 60000,
            tick_server_ms: 51408,
            tick_server_ms_per_tick: 92.13,
            entity_tick_ms: 11668,
            entity_tick_share_of_tick_server_pct: 22.7,
            spore_subtree_self_ms: 2064,
            spore_pathfinding_self_ms: 108,
            spore_pathfinding_share_of_entity_tick_pct: 0.93,
            immersive_seasons_on_world_tick_ms: onWorldTick,
            immersive_seasons_share_of_tick_server_pct: share,
            immersive_seasons_chunk_blocking_ms: onWorldTick === null ? null : 14828,
            immersive_seasons_park_ms: onWorldTick === null ? null : 12980,
            flowing_fluids_fluid_tick_ms: 13676,
            flowing_fluids_fluid_tick_share_of_thread_pct: 22.79,
            flowing_fluids_in_tick_server_ms: 5908,
            flowing_fluids_in_tick_server_share_pct: 11.49,
            flowing_fluids_postgen_tick_ms: 7768,
            flowing_fluids_connected_search_self_ms: 2248,
          },
          render: {
            thread_total_ms: 0,
            gpu_sync_wait_ms: 0,
            compute_face_normal_ms: 0,
            buffer_add_vertex_ms: 0,
            entity_shader_self_ms: 0,
            entity_shader_share_pct: null,
          },
        },
      },
    },
  };
  const reportPath = path.join(root, "audit-report.json");
  writeFileSync(reportPath, JSON.stringify(report));
  return { instance, report: reportPath, state: path.join(root, "state.json") };
}

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function section(out: string, id: string): string {
  const start = out.indexOf(`] ${id} —`);
  if (start < 0) return "";
  const next = out.indexOf("\n[", start + 1);
  return out.slice(start, next < 0 ? undefined : next);
}

test("immersive-seasons-budget: dry-run is applicable with the exact two-line diff and writes nothing", () => {
  const f = makeFixture();
  const configPath = path.join(f.instance, "config", "immersive_seasons.json");
  const before = sha(configPath);
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.equal(r.status, 0, r.out);
  const sec = section(r.out, "immersive-seasons-budget");
  assert.ok(sec.includes("status: APPLICABLE"), sec);
  assert.ok(sec.includes('"maxChunksToProcessPerTick": 10 -> 2') || sec.includes("maxChunksToProcessPerTick: 10 -> 2"), sec);
  assert.ok(sec.includes("minChunksToProcessPerTick: 1 -> 0"), sec);
  assert.ok(sec.includes('line 3: -   "maxChunksToProcessPerTick": 10,'), sec);
  assert.ok(sec.includes('line 3: +   "maxChunksToProcessPerTick": 2,'), sec);
  assert.ok(sec.includes('line 2: -   "minChunksToProcessPerTick": 1,'), sec);
  assert.ok(sec.includes('line 2: +   "minChunksToProcessPerTick": 0,'), sec);
  assert.equal(sha(configPath), before);
  assert.equal(existsSync(f.state), false);
});

test("immersive-seasons-budget: apply edits only the two numeric budget keys, creates a .bak and a state record; revert restores bytes", () => {
  const f = makeFixture();
  const configPath = path.join(f.instance, "config", "immersive_seasons.json");
  const before = sha(configPath);
  const applied = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(applied.status, 0, applied.out);
  assert.ok(applied.out.includes("applied"), applied.out);
  const after = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
  assert.equal(after["maxChunksToProcessPerTick"], 2);
  assert.equal(after["minChunksToProcessPerTick"], 0);
  assert.equal(after["maxUnsimulatedChunksToUpdatePerTick"], 2);
  assert.equal(after["unsimulatedChunkUpdateThreshold"], 0.05);
  assert.equal(after["snowUnderLeaves"], true);
  assert.equal(after["recalculateLoadedChunks"], false);
  assert.deepEqual(after["blockBlacklist"], []);
  assert.notEqual(sha(configPath), before);
  const state = JSON.parse(readFileSync(f.state, "utf8")) as { applied: Array<{ fix_id: string; backup: string | null; pre_sha256: string | null; post_sha256: string }> };
  const entry = state.applied.find((e) => e.fix_id === "immersive-seasons-budget");
  assert.ok(entry);
  assert.equal(entry.pre_sha256, before);
  assert.equal(entry.post_sha256, sha(configPath));
  assert.ok(entry.backup !== null && existsSync(entry.backup));
  const reverted = run(["--revert", "--state", f.state]);
  assert.equal(reverted.status, 0, reverted.out);
  assert.equal(sha(configPath), before);
});

test("immersive-seasons-budget: refused when the spark profile does not show the Immersive Seasons bottleneck", () => {
  const f = makeFixture({ onWorldTickMs: 120, share: 0.2 });
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "immersive-seasons-budget");
  assert.ok(sec.includes("REFUSED"), sec);
  assert.ok(sec.includes("onWorldTick=120 ms"), sec);
});

test("immersive-seasons-budget: refused when no spark profile is in the report", () => {
  const f = makeFixture({ onWorldTickMs: null, share: null });
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "immersive-seasons-budget");
  assert.ok(sec.includes("REFUSED"), sec);
  assert.ok(sec.includes("onWorldTick=n/a"), sec);
});

test("immersive-seasons-budget: refused when the immersive_seasons jar is missing or disabled", () => {
  const missing = makeFixture({ jar: false });
  const r1 = run(["--audit-report", missing.report, "--state", missing.state]);
  assert.ok(section(r1.out, "immersive-seasons-budget").includes("REFUSED"));
  const disabled = makeFixture({ jar: "immersive_seasons-neoforge-3.0.9-1.21.1.jar.disabled" });
  const r2 = run(["--audit-report", disabled.report, "--state", disabled.state]);
  const sec = section(r2.out, "immersive-seasons-budget");
  assert.ok(sec.includes("REFUSED"));
  assert.ok(sec.includes("is disabled"));
});

test("analyseImmersiveSeasonsBudget classifies booleans/lists as premise and numbers as budget, and proposes only the two keys", () => {
  const f = makeFixture();
  const analysis = analyseImmersiveSeasonsBudget(f.instance, {
    schema_version: "1.7.0",
    instance_path: f.instance,
    iris: { enable_shaders: false, shader_pack: null, max_shadow_render_distance: null },
    shaderpacks: [],
    gl_errors: { total: 0, by_message: {} },
    depth_blit_candidates: [],
    render_forensics_records: 0,
    options_render_distance: null,
    spark_profile: {
      files: 1,
      server: {
        thread_total_ms: 60000,
        tick_server_ms: 51408,
        tick_server_ms_per_tick: 92.13,
        entity_tick_ms: 11668,
        entity_tick_share_of_tick_server_pct: 22.7,
        spore_subtree_self_ms: 2064,
        spore_pathfinding_self_ms: 108,
        spore_pathfinding_share_of_entity_tick_pct: 0.93,
        immersive_seasons_on_world_tick_ms: 16768,
        immersive_seasons_share_of_tick_server_pct: 32.61,
        immersive_seasons_chunk_blocking_ms: 14828,
        immersive_seasons_park_ms: 12980,
        flowing_fluids_fluid_tick_ms: 13676,
        flowing_fluids_fluid_tick_share_of_thread_pct: 22.79,
        flowing_fluids_in_tick_server_ms: 5908,
        flowing_fluids_in_tick_server_share_pct: 11.49,
        flowing_fluids_postgen_tick_ms: 7768,
        flowing_fluids_connected_search_self_ms: 2248,
      },
      render: {
        thread_total_ms: 0,
        gpu_sync_wait_ms: 0,
        compute_face_normal_ms: 0,
        buffer_add_vertex_ms: 0,
        entity_shader_self_ms: 0,
        entity_shader_share_pct: null,
      },
    },
    turbofps: { exists: false, shadow_entity_distance: null, shadow_block_entity_distance: null },
  });
  assert.equal(analysis.triggers.any, true);
  assert.deepEqual(
    analysis.proposals.map((p) => `${p.key}:${p.current}->${p.proposed}`).sort(),
    ["maxChunksToProcessPerTick:10->2", "minChunksToProcessPerTick:1->0"],
  );
  const byKey = new Map(analysis.classifications.map((c) => [c.key, c]));
  assert.equal(byKey.get("snowUnderLeaves")?.classification, "premise");
  assert.equal(byKey.get("snowUnderLeaves")?.changed, false);
  assert.equal(byKey.get("biomeBlacklist")?.classification, "premise");
  assert.equal(byKey.get("maxChunksToProcessPerTick")?.classification, "budget");
  assert.equal(byKey.get("maxChunksToProcessPerTick")?.changed, true);
  assert.equal(byKey.get("minChunksToProcessPerTick")?.changed, true);
  assert.equal(byKey.get("maxUnsimulatedChunksToUpdatePerTick")?.changed, false);
});
