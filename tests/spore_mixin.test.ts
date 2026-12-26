import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const JAR = path.join(REPO, "fixes-and-resolutions", "patches", "spore-path-throttle", "build", "spore-path-throttle-1.0.0.jar");
const MIXIN_CLASSES = [
  "sporepaththrottle.mixin.PathNavigationReuseMixin",
  "sporepaththrottle.mixin.ExpPathFinderBudgetMixin",
];
const REGISTRY = path.join(REPO, "fixes-and-resolutions", "registry.json");

interface MethodBlock {
  header: string;
  body: string;
  isStatic: boolean;
}

function javapOut(fqcn: string): string | null {
  const res = spawnSync("javap", ["-v", "-p", "-cp", JAR, fqcn], { encoding: "utf8" });
  if (res.error !== undefined && (res.error as NodeJS.ErrnoException).code === "ENOENT") return null;
  if (res.status !== 0) throw new Error(`javap failed for ${fqcn}: ${res.stderr}`);
  return res.stdout;
}

function methodBlocks(javapText: string): MethodBlock[] {
  const lines = javapText.split(/\r?\n/);
  const out: MethodBlock[] = [];
  const headerRe = /^ {2}(?! *descriptor:| *flags:| *Code:| *Runtime| *ConstantValue:| *Signature:| *Exceptions:| *LineNumberTable:| *StackMapTable:| *LocalVariableTable:| *NestMembers:)[^\s].*\(.*\).*;$/;
  for (let i = 0; i < lines.length; i += 1) {
    const header = lines[i] ?? "";
    if (!headerRe.test(header)) continue;
    const bodyLines: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j += 1) {
      const line = lines[j] ?? "";
      if (headerRe.test(line)) break;
      bodyLines.push(line);
    }
    const body = bodyLines.join("\n");
    out.push({ header: header.trim(), body, isStatic: /\bACC_STATIC\b/.test(body) || /\bstatic\b/.test(header) });
    i = j - 1;
  }
  return out;
}

test("spore-path-throttle jar sha256 equals registry.json", () => {
  assert.ok(existsSync(JAR), `built jar missing: ${JAR}`);
  const actual = createHash("sha256").update(readFileSync(JAR)).digest("hex");
  const registry = JSON.parse(readFileSync(REGISTRY, "utf8")) as { fixes: Array<{ id: string; jar_sha256?: string }> };
  const entry = registry.fixes.find((f) => f.id === "spore-path-throttle");
  assert.ok(entry !== undefined, "registry entry spore-path-throttle missing");
  assert.equal(actual, entry.jar_sha256);
});

test("mixin handlers targeting <init> before super() are static (Mixin rule that crashed 2026-12-26)", (t) => {
  const outputs: string[] = [];
  for (const fqcn of MIXIN_CLASSES) {
    const text = javapOut(fqcn);
    if (text === null) {
      t.skip("javap not on PATH");
      return;
    }
    outputs.push(text);
    for (const block of methodBlocks(text)) {
      const isInjection = block.body.includes("org.spongepowered.asm.mixin.injection.");
      if (!isInjection) continue;
      const targetsCtorHead = block.body.includes('method=["<init>"]') && block.body.includes('value="HEAD"');
      if (targetsCtorHead) {
        assert.equal(
          block.isStatic,
          true,
          `handler before super() must be static: ${block.header} (Mixin throws InvalidInjectionException otherwise)`,
        );
      }
    }
  }
  const expText = outputs[1] ?? "";
  assert.ok(expText.includes("org.spongepowered.asm.mixin.injection.ModifyVariable("), "ExpPathFinderBudgetMixin must carry @ModifyVariable");
});

test("mixin handlers declare the javap-verified descriptors and @Mixin targets", (t) => {
  const pathNav = javapOut(MIXIN_CLASSES[0] ?? "");
  const expFinder = javapOut(MIXIN_CLASSES[1] ?? "");
  if (pathNav === null || expFinder === null) {
    t.skip("javap not on PATH");
    return;
  }
  assert.ok(pathNav.includes('method=["createPath(Ljava/util/Set;IZIF)Lnet/minecraft/world/level/pathfinder/Path;"]'));
  assert.ok(pathNav.includes('method=["moveTo(Lnet/minecraft/world/level/pathfinder/Path;D)Z"]'));
  assert.ok(pathNav.includes("Lnet/minecraft/world/entity/ai/navigation/PathNavigation;"));
  assert.ok(expFinder.includes("com.Harbinger.Spore.Sentities.AI.NeuralProcessing.Experimental.ExpPathFinder"));
});
