import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRulesJson } from "../src/lib/rules.ts";
import { auditMixins } from "../src/2_mixin_inspector.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const RULES = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));

/** Find the sponge-mixin jar in the local Minecraft libraries (MC_LIBRARIES or the default WSL path). */
function findMixinJar(): string | null {
  const libs = process.env.MC_LIBRARIES ?? "/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries";
  const root = path.join(libs, "net", "fabricmc", "sponge-mixin");
  if (!existsSync(root)) return null;
  for (const ver of readdirSync(root).sort()) {
    const dir = path.join(root, ver);
    for (const file of readdirSync(dir).sort()) {
      if (file.endsWith(".jar") && !file.includes("-sources")) return path.join(dir, file);
    }
  }
  return null;
}

function javacAvailable(): boolean {
  const res = spawnSync("javac", ["-version"], { encoding: "utf8" });
  return res.status === 0;
}

function buildMixinJar(className: string, isStatic: boolean): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-mixin-test-"));
  const pkg = "bad";
  const srcDir = path.join(root, "src", pkg);
  const classes = path.join(root, "classes");
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(path.join(classes, pkg), { recursive: true });
  const mod = isStatic ? " static" : "";
  const source = `package ${pkg};
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyVariable;
@Mixin(targets = "java.lang.StringBuilder")
public abstract class ${className} {
    @ModifyVariable(method = "<init>", at = @At("HEAD"), argsOnly = true, ordinal = 0)
    private${mod} int clamp(int value) { return value; }
}
`;
  writeFileSync(path.join(srcDir, `${className}.java`), source, "utf8");
  writeFileSync(
    path.join(root, "src", `${pkg}.mixins.json`),
    JSON.stringify({
      required: true,
      minVersion: "0.8",
      package: pkg,
      compatibilityLevel: "JAVA_21",
      mixins: [className],
    }),
  );
  const mixinJar = findMixinJar();
  assert.ok(mixinJar !== null, "sponge-mixin jar not found");
  const cp = spawnSync(
    "javac",
    ["--release", "21", "-cp", mixinJar, "-d", classes, path.join(srcDir, `${className}.java`)],
    { encoding: "utf8" },
  );
  assert.equal(cp.status, 0, `javac failed: ${cp.stderr}`);
  writeFileSync(path.join(classes, `${pkg}.mixins.json`), readFileSync(path.join(root, "src", `${pkg}.mixins.json`)));
  const jarPath = path.join(root, "mods", "synthetic.jar");
  mkdirSync(path.dirname(jarPath), { recursive: true });
  const j = spawnSync("jar", ["--create", "--file", jarPath, "-C", classes, "."], { encoding: "utf8" });
  assert.equal(j.status, 0, `jar failed: ${j.stderr}`);
  const instance = path.join(root, "instance");
  mkdirSync(path.join(instance, "mods"), { recursive: true });
  writeFileSync(path.join(instance, "mods", "synthetic.jar"), readFileSync(jarPath));
  return instance;
}

test("mixin inspector flags a non-static @ModifyVariable handler at HEAD of <init>", async (t) => {
  if (!javacAvailable() || findMixinJar() === null) {
    t.skip("javac or sponge-mixin jar not available");
    return;
  }
  const instance = buildMixinJar("BadMixin", false);
  const summary = await auditMixins(instance, RULES);
  assert.equal(summary.parsed.handlers_total, 1);
  assert.equal(summary.errors.length, 1, summary.errors.join("\n"));
  assert.match(summary.errors[0] ?? "", /invalid handler: bad\.BadMixin#clamp \(@ModifyVariable\) targets <init> at HEAD but is not static/);
});

test("mixin inspector accepts the same handler when it is static", async (t) => {
  if (!javacAvailable() || findMixinJar() === null) {
    t.skip("javac or sponge-mixin jar not available");
    return;
  }
  const instance = buildMixinJar("GoodMixin", true);
  const summary = await auditMixins(instance, RULES);
  assert.equal(summary.parsed.handlers_total, 1);
  assert.deepEqual(summary.errors, []);
});
