import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverInstances } from "../src/lib/launchers.ts";

test("discovery recognizes prism, curgeforge, modrinth and plain layouts under a custom root", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-launchers-"));
  const mk = (...p: string[]): string => {
    const d = path.join(root, ...p);
    mkdirSync(d, { recursive: true });
    return d;
  };
  // Prism: <inst>/instance.cfg + <inst>/minecraft/mods
  const prism = mk("prism-instances", "pack-a");
  writeFileSync(path.join(prism, "instance.cfg"), "name=pack-a\n");
  mk("prism-instances", "pack-a", "minecraft", "mods");
  writeFileSync(path.join(root, "prism-instances", "pack-a", "minecraft", "mods", "x.jar"), "x");
  // CurseForge: <inst>/minecraftinstance.json + mods
  const cf = mk("cf-instances", "pack-b");
  writeFileSync(path.join(cf, "minecraftinstance.json"), "{}");
  mk("cf-instances", "pack-b", "mods");
  // Modrinth: <profile>/profile.json + mods
  const mr = mk("modrinth-profiles", "pack-c");
  writeFileSync(path.join(mr, "profile.json"), "{}");
  mk("modrinth-profiles", "pack-c", "mods");
  mk("modrinth-profiles", "pack-c", "logs");
  writeFileSync(path.join(mr, "logs", "latest.log"), "log\n");
  // plain: <dir>/mods only
  mk("plain", "pack-d", "mods");
  // not an instance
  mk("plain", "not-an-instance");

  const found = discoverInstances([
    path.join(root, "prism-instances"),
    path.join(root, "cf-instances"),
    path.join(root, "modrinth-profiles"),
    path.join(root, "plain"),
  ]);
  const byName = new Map(found.map((f) => [f.name, f]));
  assert.ok(byName.has("pack-a"));
  assert.equal(byName.get("pack-a")?.game_dir, path.join(root, "prism-instances", "pack-a", "minecraft"));
  assert.equal(byName.get("pack-a")?.mods, 1);
  assert.ok(byName.has("pack-b"));
  assert.equal(byName.get("pack-b")?.game_dir, path.join(root, "cf-instances", "pack-b"));
  assert.ok(byName.has("pack-c"));
  assert.equal(byName.get("pack-c")?.has_latest_log, true);
  assert.ok(byName.has("pack-d"));
  assert.equal(byName.has("not-an-instance"), false);
});
