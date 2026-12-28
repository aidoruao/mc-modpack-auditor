import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRules, mergeRules, parseRulesJson } from "../src/lib/rules.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "fixes-and-resolutions", "apply_resolutions.ts");
const BASE_RULES = path.join(REPO, "rules", "known_patterns.json");

function sha(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const OVERLAY = {
  log_spam: [{ id: "custom_noise", label: "Custom noise", match: "custom noise marker" }],
  jvm: { required_pairs: [["-XX:+UseZGC", "-XX:+ZGenerational"], ["-XX:+UseG1GC"]] },
  profiler: {
    suspects: [
      {
        id: "custom_suspect",
        label: "Custom suspect",
        patterns: ["com.example.Mymod#tick"],
        remediation: "Cache the value.",
      },
      { id: "fluid_tick_burst", label: "REPLACED base suspect", patterns: ["FlowingFluid#tick"] },
    ],
  },
};

function makeInstance(): { instance: string; report: string; state: string; localDir: string; root: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-auditor-local-"));
  const instance = path.join(root, "instance");
  mkdirSync(path.join(instance, "config"), { recursive: true });
  mkdirSync(path.join(instance, "logs"), { recursive: true });
  mkdirSync(path.join(instance, "mods"), { recursive: true });
  writeFileSync(path.join(instance, "logs", "latest.log"), "");
  writeFileSync(path.join(instance, "config", "example.json"), '{\n  "maxThings": 10,\n  "other": 1\n}\n');
  writeFileSync(path.join(instance, "mods", "mymod-1.0.jar"), "mymod");

  const localDir = path.join(root, "local");
  mkdirSync(path.join(localDir, "patches"), { recursive: true });
  writeFileSync(path.join(localDir, "patterns.json"), JSON.stringify(OVERLAY));
  const jar = path.join(localDir, "patches", "my-local-mixin-1.0.0.jar");
  writeFileSync(jar, "local-mixin-jar-bytes");
  writeFileSync(
    path.join(localDir, "registry.json"),
    JSON.stringify({
      schema_version: "1.0.0",
      fixes: [
        {
          id: "local-config-budget",
          kind: "config-tuning",
          title: "Local numeric budget",
          description: "cap maxThings",
          config_edit: { file: "config/example.json", key: "maxThings", from: 10, to: 2 },
        },
        {
          id: "local-mixin-jar",
          kind: "jar-install",
          title: "Local mixin jar",
          description: "install my local jar",
          jar_source: path.relative(REPO, jar),
          jar_target_name: "my-local-mixin-1.0.0.jar",
          jar_sha256: sha(jar),
          requires_mods: ["mymod"],
        },
      ],
    }),
  );

  const report = path.join(root, "audit-report.json");
  writeFileSync(
    report,
    JSON.stringify({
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
      spark_auditor: { spark_profile_summary: null },
    }),
  );
  return { instance, report, state: path.join(root, "state.json"), localDir, root };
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

test("loadRules without a local overlay equals the base rules exactly (byte-identical determinism)", () => {
  const base = parseRulesJson(readFileSync(BASE_RULES, "utf8"));
  const missing = loadRules({ basePath: BASE_RULES, localPath: path.join(os.tmpdir(), "no-such-dir", "patterns.json") });
  assert.equal(missing.overlayApplied, false);
  assert.equal(JSON.stringify(missing.rules), JSON.stringify(base));
  const noPath = loadRules({ basePath: BASE_RULES });
  assert.equal(JSON.stringify(noPath.rules), JSON.stringify(base));
  // canonical serialisation is stable across two runs
  assert.equal(JSON.stringify(mergeRules(base, {})), JSON.stringify(base));
});

test("mergeRules: overlay replaces same-id entries, appends new ones sorted, keeps the base untouched", () => {
  const baseText = readFileSync(BASE_RULES, "utf8");
  const base = parseRulesJson(baseText);
  const merged = mergeRules(base, OVERLAY as Parameters<typeof mergeRules>[1]);
  // base object not mutated
  assert.equal(readFileSync(BASE_RULES, "utf8"), baseText);
  // new log spam added, sorted by id
  const spamIds = merged.log_spam.map((r) => r.id);
  assert.ok(spamIds.includes("custom_noise"));
  assert.deepEqual(spamIds, [...spamIds].sort());
  // same-id suspect replaced, new suspect appended sorted
  const fluid = merged.profiler.suspects.find((s) => s.id === "fluid_tick_burst");
  assert.equal(fluid?.label, "REPLACED base suspect");
  const custom = merged.profiler.suspects.find((s) => s.id === "custom_suspect");
  assert.equal(custom?.remediation, "Cache the value.");
  const suspectIds = merged.profiler.suspects.map((s) => s.id);
  assert.deepEqual(suspectIds, [...suspectIds].sort());
  // required pairs: base kept, new appended unique and sorted
  assert.ok(merged.jvm.required_pairs.some((p) => p.join("|") === "-XX:+UseG1GC"));
  assert.equal(merged.jvm.required_pairs.filter((p) => p.join("|") === "-XX:+UseZGC|-XX:+ZGenerational").length, 1);
  // everything else identical
  assert.deepEqual(merged.log_signals, base.log_signals);
  assert.deepEqual(merged.mixin, base.mixin);
});

test("local registry overlay applies generic config-tuning and jar-install fixes end to end, and reverts", () => {
  const f = makeInstance();
  const dry = run(["--audit-report", f.report, "--state", f.state, "--local-dir", f.localDir]);
  assert.equal(dry.status, 0, dry.out);
  const cfg = section(dry.out, "local-config-budget");
  assert.ok(cfg.includes("status: APPLICABLE"), cfg);
  assert.ok(cfg.includes('line 2: -   "maxThings": 10,'), cfg);
  assert.ok(cfg.includes('line 2: +   "maxThings": 2,'), cfg);
  const jar = section(dry.out, "local-mixin-jar");
  assert.ok(jar.includes("status: APPLICABLE"), jar);
  assert.ok(jar.includes("mymod-1.0.jar"), jar);

  const before = sha(path.join(f.instance, "config", "example.json"));
  const applied = run(["--audit-report", f.report, "--state", f.state, "--local-dir", f.localDir, "--apply"]);
  assert.equal(applied.status, 0, applied.out);
  const after = JSON.parse(readFileSync(path.join(f.instance, "config", "example.json"), "utf8")) as Record<string, unknown>;
  assert.equal(after["maxThings"], 2);
  assert.equal(after["other"], 1);
  assert.notEqual(sha(path.join(f.instance, "config", "example.json")), before);
  const target = path.join(f.instance, "mods", "my-local-mixin-1.0.0.jar");
  assert.equal(existsSync(target), true);
  assert.equal(sha(target), sha(path.join(f.localDir, "patches", "my-local-mixin-1.0.0.jar")));

  const reverted = run(["--revert", "--state", f.state]);
  assert.equal(reverted.status, 0, reverted.out);
  assert.equal(sha(path.join(f.instance, "config", "example.json")), before);
  assert.equal(existsSync(target), false);
});

test("local registry overlay refuses a jar-install when its required mod is missing", () => {
  const f = makeInstance();
  // remove the required mod jar
  const mod = path.join(f.instance, "mods", "mymod-1.0.jar");
  renameSync(mod, `${mod}.disabled`);
  const dry = run(["--audit-report", f.report, "--state", f.state, "--local-dir", f.localDir]);
  const jar = section(dry.out, "local-mixin-jar");
  assert.ok(jar.includes("REFUSED"), jar);
  assert.ok(jar.includes("no mymod*.jar in mods/"), jar);
});
