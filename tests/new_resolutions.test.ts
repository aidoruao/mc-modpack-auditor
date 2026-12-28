import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyseEntityShaderBudget } from "../fixes-and-resolutions/tuning/entity-shader-budget.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "fixes-and-resolutions", "apply_resolutions.ts");

function sha(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function frameLine(ts: number, on: boolean, fps: number): string {
  return `[25Dec2026 13:09:30.000] [Render thread/INFO] [KubeJS Client/]: [RENDER_FORENSICS] ${JSON.stringify({
    event: "FRAME",
    frames: 300,
    span_ms: 5000,
    fps,
    ms: 1000 / fps,
    ms_max: 50,
    fb: "1536x793",
    shader_pack_in_use: on,
    ts,
  })}\n`;
}

const TURBOFPS = `{
  "enabled": true,
  "entityCulling": true,
  "shadowCulling": true,
  "shadowEntityDistance": 32,
  "shadowBlockEntityDistance": 24,
  "renderScale": true,
  "renderScalePercent": 80,
  "targetFps": 238
}
`;

interface FixtureOptions {
  shaderOnFps?: number | null;
  sparkEntityShaderSharePct?: number | null;
  sparkPathfindingSelfMs?: number | null;
  turbofps?: string;
  sporeJar?: string | boolean;
}

interface Fixture {
  instance: string;
  report: string;
  state: string;
}

function makeFixture(options: FixtureOptions = {}): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-auditor-budget-"));
  const instance = path.join(root, "instance");
  mkdirSync(path.join(instance, "config"), { recursive: true });
  mkdirSync(path.join(instance, "logs"), { recursive: true });
  mkdirSync(path.join(instance, "shaderpacks"), { recursive: true });
  mkdirSync(path.join(instance, "mods"), { recursive: true });
  writeFileSync(
    path.join(instance, "config", "iris.properties"),
    "# test\nenableShaders=true\nmaxShadowRenderDistance=9\nshaderPack=FOOTPACK.zip\n",
  );
  writeFileSync(path.join(instance, "config", "turbofps.json"), options.turbofps ?? TURBOFPS);
  writeFileSync(path.join(instance, "options.txt"), "renderDistance:12\nmaxFps:260\n");
  writeFileSync(path.join(instance, "shaderpacks", "FOOTPACK.zip"), "placeholder");
  writeFileSync(path.join(instance, "mods", "kubejs-neoforge-2101.7.2-build.381.jar"), "kjs");
  if (typeof options.sporeJar === "string") {
    writeFileSync(path.join(instance, "mods", options.sporeJar), "spore");
  } else if (options.sporeJar === true) {
    writeFileSync(path.join(instance, "mods", "spore_1.21.1_2.2.0j_neo.jar"), "spore");
  }
  const fps = options.shaderOnFps === undefined ? 45 : options.shaderOnFps;
  const tail = fps === null ? "" : frameLine(1, false, 80) + frameLine(2, true, fps);
  writeFileSync(path.join(instance, "logs", "latest.log"), tail);

  const share = options.sparkEntityShaderSharePct ?? null;
  const pathMs = options.sparkPathfindingSelfMs ?? null;
  const sparkSummary =
    share === null && pathMs === null
      ? null
      : {
          files: [{}],
          metrics: {
            server: {
              thread_total_ms: 133092,
              tick_server_ms: 58240,
              tick_server_ms_per_tick: 22.15,
              entity_tick_ms: 39548,
              entity_tick_share_of_tick_server_pct: 67.91,
              spore_subtree_self_ms: 15496,
              spore_pathfinding_self_ms: pathMs,
              spore_pathfinding_share_of_entity_tick_pct: pathMs === null ? null : (pathMs / 39548) * 100,
            },
            render: {
              thread_total_ms: 133092,
              gpu_sync_wait_ms: 18620,
              compute_face_normal_ms: 8352,
              buffer_add_vertex_ms: 3736,
              entity_shader_self_ms: 12088,
              entity_shader_share_pct: share,
            },
          },
        };

  const report = {
    schema_version: "1.5.0",
    instance: { path: instance, name: "instance" },
    shader_pipeline: {
      iris: {
        path: "config/iris.properties",
        exists: true,
        enable_shaders: true,
        shader_pack: "FOOTPACK.zip",
        max_shadow_render_distance: 9,
      },
      shaderpacks: { packs: [{ name: "FOOTPACK.zip", sidecar_options: null, settings_files: [] }] },
      options: { values: { renderDistance: "12" } },
      gl_errors: { total: 0, by_message: {} },
      render_forensics_records: fps === null ? 0 : 2,
      render_hooks: { depth_blit_candidates: [] },
      turbofps: {
        exists: true,
        fields: {
          shadowEntityDistance: 32,
          shadowBlockEntityDistance: 24,
        },
      },
    },
    spark_auditor: { spark_profile_summary: sparkSummary },
  };
  const reportPath = path.join(root, "audit-report.json");
  writeFileSync(reportPath, JSON.stringify(report));
  return { instance, report: reportPath, state: path.join(root, "state.json") };
}

function run(args: string[]): { status: number; out: string } {
  const res = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: res.status ?? -1, out: `${res.stdout}${res.stderr}` };
}

function section(out: string, id: string): string {
  const start = out.indexOf(id);
  assert.ok(start >= 0, `plan ${id} missing from output:\n${out}`);
  const next = out.indexOf("\n[", start + id.length);
  return next < 0 ? out.slice(start) : out.slice(start, next);
}

test("entity-shader-budget: dry-run shows the numeric diff and writes nothing", () => {
  const f = makeFixture();
  const turboPath = path.join(f.instance, "config", "turbofps.json");
  const before = sha(turboPath);
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.equal(r.status, 0, r.out);
  const sec = section(r.out, "entity-shader-budget");
  assert.ok(sec.includes("status: APPLICABLE"), sec);
  assert.ok(sec.includes('"shadowEntityDistance": 32'), sec);
  assert.ok(sec.includes('"shadowEntityDistance": 16'), sec);
  assert.ok(sec.includes('"shadowBlockEntityDistance": 24'), sec);
  assert.ok(sec.includes('"shadowBlockEntityDistance": 12'), sec);
  assert.equal(sha(turboPath), before);
  assert.equal(existsSync(f.state), false);
});

test("entity-shader-budget: apply edits only the two numeric keys and revert restores bytes", () => {
  const f = makeFixture();
  const turboPath = path.join(f.instance, "config", "turbofps.json");
  const before = readFileSync(turboPath, "utf8");
  const beforeJson = JSON.parse(before) as Record<string, unknown>;
  const r = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(r.status, 0, r.out);
  const after = JSON.parse(readFileSync(turboPath, "utf8")) as Record<string, unknown>;
  assert.equal(after.shadowEntityDistance, 16);
  assert.equal(after.shadowBlockEntityDistance, 12);
  for (const key of Object.keys(beforeJson)) {
    if (key === "shadowEntityDistance" || key === "shadowBlockEntityDistance") continue;
    assert.deepEqual(after[key], beforeJson[key], `key ${key} must be unchanged`);
  }
  assert.equal(after.shadowCulling, true);
  assert.equal(after.entityCulling, true);

  const r2 = run(["--revert", "--state", f.state]);
  assert.equal(r2.status, 0, r2.out);
  assert.equal(readFileSync(turboPath, "utf8"), before);
  assert.equal(existsSync(path.join(f.instance, "mods", "spore-path-throttle-1.0.0.jar")), false);
});

test("entity-shader-budget: refused when shader-on fps >= 60 and spark share <= 5%", () => {
  const f = makeFixture({ shaderOnFps: 75 });
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "entity-shader-budget");
  assert.ok(sec.includes("status: REFUSED"), sec);
  assert.ok(sec.includes("trigger:"), sec);
});

test("entity-shader-budget: spark trigger (b) fires with share > 5% and shadowEntityDistance > 16, without RENDER_FORENSICS data", () => {
  const f = makeFixture({ shaderOnFps: null, sparkEntityShaderSharePct: 9.08 });
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "entity-shader-budget");
  assert.ok(sec.includes("status: APPLICABLE"), sec);
  const analysis = analyseEntityShaderBudget(
    f.instance,
    {
      schema_version: "1.5.0",
      instance_path: f.instance,
      iris: { enable_shaders: true, shader_pack: "FOOTPACK.zip", max_shadow_render_distance: 9 },
      shaderpacks: [],
      gl_errors: { total: 0, by_message: {} },
      depth_blit_candidates: [],
      render_forensics_records: 0,
      options_render_distance: 12,
      spark_profile: {
        files: 1,
        server: {
          thread_total_ms: 133092,
          tick_server_ms: 58240,
          tick_server_ms_per_tick: 10,
          entity_tick_ms: 39548,
          entity_tick_share_of_tick_server_pct: 67.91,
          spore_subtree_self_ms: 15496,
          spore_pathfinding_self_ms: 5284,
          spore_pathfinding_share_of_entity_tick_pct: 13.36,
          immersive_seasons_on_world_tick_ms: null,
          immersive_seasons_share_of_tick_server_pct: null,
          immersive_seasons_chunk_blocking_ms: null,
          immersive_seasons_park_ms: null,
          flowing_fluids_fluid_tick_ms: null,
          flowing_fluids_fluid_tick_share_of_thread_pct: null,
          flowing_fluids_in_tick_server_ms: null,
          flowing_fluids_in_tick_server_share_pct: null,
          flowing_fluids_postgen_tick_ms: null,
          flowing_fluids_connected_search_self_ms: null,
        },
        render: {
          thread_total_ms: 133092,
          gpu_sync_wait_ms: 18620,
          compute_face_normal_ms: 8352,
          buffer_add_vertex_ms: 3736,
          entity_shader_self_ms: 12088,
          entity_shader_share_pct: 9.08,
        },
      },
      turbofps: { exists: true, shadow_entity_distance: 32, shadow_block_entity_distance: 24 },
    },
  );
  assert.equal(analysis.triggers.spark_trigger, true);
  assert.equal(analysis.triggers.any, true);
  assert.equal(analysis.proposals.length, 2);
});

test("entity-shader-budget: refused when the shadow distances are already at the budget", () => {
  const f = makeFixture({
    turbofps: TURBOFPS.replace('"shadowEntityDistance": 32', '"shadowEntityDistance": 16').replace(
      '"shadowBlockEntityDistance": 24',
      '"shadowBlockEntityDistance": 12',
    ),
  });
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "entity-shader-budget");
  assert.ok(sec.includes("status: REFUSED"), sec);
});

test("spore-path-throttle: apply installs the jar with the registry sha256 and revert removes it", () => {
  const f = makeFixture({ sporeJar: true, sparkPathfindingSelfMs: 5284 });
  const registry = JSON.parse(readFileSync(path.join(REPO, "fixes-and-resolutions", "registry.json"), "utf8")) as {
    fixes: Array<{ id: string; jar_sha256?: string }>;
  };
  const expected = registry.fixes.find((x) => x.id === "spore-path-throttle")?.jar_sha256;
  assert.ok(expected !== undefined && expected.length === 64);
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "spore-path-throttle");
  assert.ok(sec.includes("status: APPLICABLE"), sec);
  assert.ok(sec.includes("spore-path-throttle-1.0.0.jar"), sec);

  const r2 = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(r2.status, 0, r2.out);
  const jar = path.join(f.instance, "mods", "spore-path-throttle-1.0.0.jar");
  assert.ok(existsSync(jar));
  assert.equal(sha(jar), expected);

  const r3 = run(["--revert", "--state", f.state]);
  assert.equal(r3.status, 0, r3.out);
  assert.equal(existsSync(jar), false);
});

test("spore-path-throttle: refused when no spore jar is enabled", () => {
  const f = makeFixture({ sporeJar: false, sparkPathfindingSelfMs: 5284 });
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "spore-path-throttle");
  assert.ok(sec.includes("status: REFUSED"), sec);
  assert.ok(sec.includes("spore jar enabled in mods/"), sec);
});

test("spore-path-throttle: refused when the spark profile pathfinding share is below the trigger", () => {
  const f = makeFixture({ sporeJar: true, sparkPathfindingSelfMs: 1000 });
  const r = run(["--audit-report", f.report, "--state", f.state]);
  const sec = section(r.out, "spore-path-throttle");
  assert.ok(sec.includes("status: REFUSED"), sec);
  assert.ok(sec.includes("spore pathfinding self-time"), sec);
});

test("spore-path-throttle: a bare spore.jar satisfies the spore precondition, this patch's own jar does not", () => {
  const bare = makeFixture({ sporeJar: "spore.jar", sparkPathfindingSelfMs: 5284 });
  const r1 = run(["--audit-report", bare.report, "--state", bare.state]);
  assert.ok(section(r1.out, "spore-path-throttle").includes("status: APPLICABLE"), r1.out);

  const ownOnly = makeFixture({ sporeJar: "spore-path-throttle-1.0.0.jar", sparkPathfindingSelfMs: 5284 });
  const r2 = run(["--audit-report", ownOnly.report, "--state", ownOnly.state]);
  const sec = section(r2.out, "spore-path-throttle");
  assert.ok(sec.includes("status: REFUSED"), sec);
  assert.ok(sec.includes("spore jar enabled in mods/"), sec);
});
