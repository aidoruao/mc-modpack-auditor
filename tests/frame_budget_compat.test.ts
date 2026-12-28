import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "fixes-and-resolutions", "apply_resolutions.ts");
const JAR = path.join(REPO, "fixes-and-resolutions", "patches", "frame-budget-compat", "build", "frame-budget-compat-1.0.0.jar");

function sha(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function makeInstance(withMods = true): { instance: string; report: string; state: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-fbc-"));
  const instance = path.join(root, "instance");
  mkdirSync(path.join(instance, "mods"), { recursive: true });
  if (withMods) {
    writeFileSync(path.join(instance, "mods", "chunkanimatorneoforge-1.21.1-1.2.0.jar"), "ca");
    writeFileSync(path.join(instance, "mods", "spatial-gui-1.13.3-1.21.1-neoforge.jar"), "sg");
    writeFileSync(path.join(instance, "mods", "turbofps-1.9.0.jar"), "tf");
  }
  const report = path.join(root, "audit-report.json");
  writeFileSync(report, JSON.stringify({ schema_version: "1.7.0", instance: { path: instance }, shader_pipeline: {} }));
  return { instance, report, state: path.join(root, "state.json") };
}

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test("frame-budget-compat: dry-run is applicable when the three target mods are enabled", () => {
  const f = makeInstance();
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("[6/6] frame-budget-compat"), r.out);
  assert.ok(r.out.includes("status: APPLICABLE"), r.out);
  assert.equal(existsSync(path.join(f.instance, "mods", "frame-budget-compat-1.0.0.jar")), false);
});

test("frame-budget-compat: apply installs the registry-sha jar and revert removes it", () => {
  const f = makeInstance();
  const a = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(a.status, 0, a.out);
  const target = path.join(f.instance, "mods", "frame-budget-compat-1.0.0.jar");
  assert.equal(existsSync(target), true);
  assert.equal(sha(target), sha(JAR));
  const rv = run(["--revert", "--state", f.state]);
  assert.equal(rv.status, 0, rv.out);
  assert.equal(existsSync(target), false);
});

test("frame-budget-compat: refused when a target mod is missing", () => {
  const f = makeInstance(false);
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.ok(r.out.includes("status: REFUSED"), r.out);
  assert.ok(r.out.includes("no ChunkAnimator jar in mods/"), r.out);
});
