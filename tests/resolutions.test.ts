import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "fixes-and-resolutions", "apply_resolutions.ts");
const REGISTRY = JSON.parse(readFileSync(path.join(REPO, "fixes-and-resolutions", "registry.json"), "utf8")) as {
  fixes: Array<{ id: string; jar_sha256?: string }>;
};

function sha(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function auditLine(payload: unknown): string {
  return `[25Dec2026 13:09:23.987] [Render thread/INFO] [GL Forensics/]: [GL_FORENSICS] ${JSON.stringify(payload)}\n`;
}

function frameLine(ts: number, on: boolean): string {
  return `[25Dec2026 13:09:30.000] [Render thread/INFO] [KubeJS Client/]: [RENDER_FORENSICS] ${JSON.stringify({
    event: "FRAME",
    frames: 300,
    span_ms: 5000,
    fps: 60,
    ms: 16.5,
    ms_max: 40,
    fb: "1536x793",
    shader_pack_in_use: on,
    ts,
  })}\n`;
}

interface Fixture {
  instance: string;
  report: string;
  state: string;
}

function makeFixture(options: { glErrors: number; enableShaders: boolean }): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-auditor-fix-"));
  const instance = path.join(root, "instance");
  mkdirSync(path.join(instance, "config"), { recursive: true });
  mkdirSync(path.join(instance, "logs"), { recursive: true });
  mkdirSync(path.join(instance, "shaderpacks"), { recursive: true });
  mkdirSync(path.join(instance, "mods"), { recursive: true });
  writeFileSync(path.join(instance, "config", "iris.properties"), `# test\nenableShaders=${options.enableShaders ? "true" : "false"}\nmaxShadowRenderDistance=15\nshaderPack=MakeUp-UltraFast-9.6b.zip\n`);
  writeFileSync(path.join(instance, "config", "turbofps.json"), JSON.stringify({ enabled: true, renderScale: true, shadowCulling: true }));
  writeFileSync(path.join(instance, "options.txt"), "renderDistance:18\nmaxFps:260\n");
  writeFileSync(path.join(instance, "shaderpacks", "MakeUp-UltraFast-9.6b.zip.txt"), "#\nSHADOW_DISTANCE_SLIDER=0\nSHADOW_QTY_SLIDER=1\n");
  writeFileSync(path.join(instance, "shaderpacks", "MakeUp-UltraFast-9.6b.zip"), "placeholder");
  writeFileSync(path.join(instance, "mods", "kubejs-neoforge-2101.7.2-build.381.jar"), "kjs");
  writeFileSync(path.join(instance, "mods", "anthology-1.2.1-1.21.1-neoforge.jar"), "anth");
  const trace = {
    event: "GL_ERROR_TRACE",
    id: 1282,
    severity: 37190,
    message: "GL_INVALID_OPERATION error generated. Depth formats do not match.",
    caller_mod: "kubejs",
    caller_class: "dev.latvian.mods.kubejs.client.highlight.HighlightRenderer$ShaderChain",
    caller_method: "clearDepth",
    caller_line: 101,
    stack: [],
    recent_fbo_mutations: [],
  };
  writeFileSync(
    path.join(instance, "logs", "latest.log"),
    (options.glErrors > 0 ? auditLine(trace) : "") + frameLine(1, false) + frameLine(2, true),
  );
  const reportPath = path.join(root, "audit-report.json");
  const report = {
    schema_version: "1.4.0",
    instance: { path: instance, name: "instance" },
    shader_pipeline: {
      iris: {
        path: "config/iris.properties",
        exists: true,
        enable_shaders: options.enableShaders,
        shader_pack: "MakeUp-UltraFast-9.6b.zip",
        max_shadow_render_distance: 15,
      },
      shaderpacks: { packs: [{ name: "MakeUp-UltraFast-9.6b.zip", sidecar_options: null, settings_files: [] }] },
      options: { values: { renderDistance: "18" } },
      gl_errors: {
        total: options.glErrors,
        by_message:
          options.glErrors > 0 ? { "GL_INVALID_OPERATION error generated. Depth formats do not match.": options.glErrors } : {},
      },
      render_forensics_records: 2,
      render_hooks: {
        depth_blit_candidates: [
          {
            jar: "kubejs-neoforge-2101.7.2-build.381.jar",
            class: "dev.latvian.mods.kubejs.client.highlight.HighlightRenderer$ShaderChain",
            method: "clearDepth",
            kind: "copy_depth_from",
          },
        ],
      },
    },
  };
  writeFileSync(reportPath, JSON.stringify(report));
  return { instance, report: reportPath, state: path.join(root, "state.json") };
}

function run(args: string[]): { status: number; out: string } {
  const res = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: res.status ?? -1, out: `${res.stdout}${res.stderr}` };
}

test("dry-run changes nothing and writes no state", () => {
  const f = makeFixture({ glErrors: 5, enableShaders: true });
  const irisBefore = sha(path.join(f.instance, "config", "iris.properties"));
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("Dry-run: nothing was written"));
  assert.equal(sha(path.join(f.instance, "config", "iris.properties")), irisBefore);
  assert.equal(existsSync(path.join(f.instance, "mods", "depth-stencil-compat-1.0.0.jar")), false);
  assert.equal(existsSync(f.state), false);
});

test("apply then revert restores bytes and removes the added jar", () => {
  const f = makeFixture({ glErrors: 5, enableShaders: true });
  const irisPath = path.join(f.instance, "config", "iris.properties");
  const irisBefore = sha(irisPath);
  const r1 = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(r1.status, 0, r1.out);
  assert.ok(readFileSync(irisPath, "utf8").includes("maxShadowRenderDistance=9"));
  const state1 = JSON.parse(readFileSync(f.state, "utf8"));
  assert.equal(state1.applied.length, 2);
  const expectedJarSha = REGISTRY.fixes.find((x) => x.id === "depth-blit-stencil-compat")?.jar_sha256;
  assert.equal(sha(path.join(f.instance, "mods", "depth-stencil-compat-1.0.0.jar")), expectedJarSha);

  const r2 = run(["--revert", "--state", f.state]);
  assert.equal(r2.status, 0, r2.out);
  const state2 = JSON.parse(readFileSync(f.state, "utf8"));
  assert.equal(state2.applied.length, 0);
  assert.equal(state2.history.length, 2);
  assert.equal(sha(irisPath), irisBefore);
  assert.equal(existsSync(path.join(f.instance, "mods", "depth-stencil-compat-1.0.0.jar")), false);
});

test("two applies in the same second keep distinct backups; revert restores the pre-existing jar", () => {
  const f = makeFixture({ glErrors: 5, enableShaders: true });
  const jar = path.join(f.instance, "mods", "depth-stencil-compat-1.0.0.jar");
  writeFileSync(jar, "previous-compat-jar");
  const previousSha = sha(jar);
  const r1 = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(r1.status, 0, r1.out);
  const r2 = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(r2.status, 0, r2.out);
  const state = JSON.parse(readFileSync(f.state, "utf8"));
  const backups = state.applied
    .filter((e: { backup: string | null }) => e.backup !== null)
    .map((e: { backup: string }) => e.backup);
  assert.equal(new Set(backups).size, backups.length, "backup paths must be unique");
  for (const b of backups) assert.ok(existsSync(b), `backup exists: ${b}`);
  const r3 = run(["--revert", "--state", f.state]);
  assert.equal(r3.status, 0, r3.out);
  assert.equal(sha(jar), previousSha);
});

test("revert refuses when a file changed after apply", () => {
  const f = makeFixture({ glErrors: 5, enableShaders: true });
  const r1 = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(r1.status, 0, r1.out);
  const jar = path.join(f.instance, "mods", "depth-stencil-compat-1.0.0.jar");
  writeFileSync(jar, "tampered");
  const r2 = run(["--revert", "--state", f.state]);
  assert.equal(r2.status, 1, r2.out);
  assert.ok(r2.out.includes("REVERT FAILED"));
  const state = JSON.parse(readFileSync(f.state, "utf8"));
  assert.ok(state.applied.length >= 1);
});

test("nothing applicable -> --apply exits non-zero and writes no state", () => {
  const f = makeFixture({ glErrors: 0, enableShaders: false });
  const r = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(r.status, 3, r.out);
  assert.equal(existsSync(f.state), false);
});

test("stale report (maxShadowRenderDistance mismatch) refuses the tuning fix", () => {
  const f = makeFixture({ glErrors: 0, enableShaders: true });
  writeFileSync(path.join(f.instance, "config", "iris.properties"), "enableShaders=true\nmaxShadowRenderDistance=12\nshaderPack=MakeUp-UltraFast-9.6b.zip\n");
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.ok(r.out.includes("maxShadowRenderDistance in the report equals the live config"));
  assert.ok(r.out.includes("status: REFUSED"));
});

test("a mid-run failure leaves earlier actions recorded in state.json (revertable)", () => {
  const f = makeFixture({ glErrors: 5, enableShaders: true });
  const irisPath = path.join(f.instance, "config", "iris.properties");
  // Make the second action (editing iris.properties) fail after the first action (jar copy) succeeded.
  execFileSync("chmod", ["444", irisPath]);
  const r = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  execFileSync("chmod", ["644", irisPath]);
  assert.notEqual(r.status, 0, r.out);
  const jar = path.join(f.instance, "mods", "depth-stencil-compat-1.0.0.jar");
  assert.ok(existsSync(jar), "jar was copied before the failure");
  const state = JSON.parse(readFileSync(f.state, "utf8"));
  assert.equal(state.applied.length, 1, "the successful action must be recorded");
  assert.equal(state.applied[0].action, "added");
  const r2 = run(["--revert", "--state", f.state]);
  assert.equal(r2.status, 0, r2.out);
  assert.equal(existsSync(jar), false, "revert removes the jar recorded before the failure");
});
