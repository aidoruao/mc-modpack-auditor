import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync, gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readNbt } from "../src/lib/nbt.ts";
import type { NbtValue } from "../src/lib/nbt.ts";
import { auditWorldLegitimacy } from "../src/8_world_legitimacy_auditor.ts";

// ---- minimal NBT writer for fixtures (big-endian tags) ----
function tag(t: number, name: string, payload: Buffer): Buffer {
  const n = Buffer.alloc(2);
  n.writeUInt16BE(name.length);
  return Buffer.concat([Buffer.from([t]), n, Buffer.from(name, "utf8"), payload]);
}
function i8(v: number): Buffer {
  const b = Buffer.alloc(1);
  b.writeInt8(v);
  return b;
}
function i32(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(v);
  return b;
}
function i64(v: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64BE(BigInt(v));
  return b;
}
function str(v: string): Buffer {
  const s = Buffer.from(v, "utf8");
  const n = Buffer.alloc(2);
  n.writeUInt16BE(s.length);
  return Buffer.concat([n, s]);
}
function compound(fields: Array<[number, string, Buffer]>): Buffer {
  return Buffer.concat([...fields.map(([t, n, p]) => tag(t, n, p)), Buffer.from([0])]);
}
function rootNbt(fields: Array<[number, string, Buffer]>): Buffer {
  return tag(10, "", compound(fields));
}

function makeInstance(opts: { hardcore?: number; allowCommands?: number; gameType?: number; lanLine?: string; commandLine?: string }): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-legit-"));
  const save = path.join(root, "saves", "TEST WORLD");
  mkdirSync(path.join(save, "playerdata"), { recursive: true });
  mkdirSync(path.join(save, "stats"), { recursive: true });
  mkdirSync(path.join(save, "advancements"), { recursive: true });
  mkdirSync(path.join(root, "logs"), { recursive: true });
  const data = compound([
    [3, "GameType", i32(opts.gameType ?? 0)],
    [1, "hardcore", i8(opts.hardcore ?? 1)],
    [1, "allowCommands", i8(opts.allowCommands ?? 0)],
    [3, "Difficulty", i32(3)],
    [8, "LevelName", str("TEST WORLD")],
    [3, "DayTime", i32(1000)],
    [3, "Time", i32(1000)],
    [4, "LastPlayed", i64(1700000000000)],
    [10, "GameRules", compound([[8, "keepInventory", str("false")], [8, "doMobSpawning", str("true")]])],
  ]);
  writeFileSync(path.join(save, "level.dat"), gzipSync(rootNbt([[10, "Data", data]])));
  writeFileSync(path.join(save, "level.dat_old"), gzipSync(rootNbt([[10, "Data", data]])));
  const pdFields: Array<[number, string, Buffer]> = [
    [3, "playerGameType", i32(0)],
    [5, "Health", (() => { const b = Buffer.alloc(4); b.writeFloatBE(20); return b; })()],
    [3, "XpLevel", i32(5)],
    [10, "abilities", compound([[1, "instabuild", i8(0)], [1, "mayfly", i8(0)], [1, "invulnerable", i8(0)]])],
  ];
  writeFileSync(path.join(save, "playerdata", "u.dat"), gzipSync(rootNbt(pdFields)));
  writeFileSync(
    path.join(save, "stats", "u.json"),
    JSON.stringify({ stats: { "minecraft:custom": { "minecraft:play_time": 72000, "minecraft:time_since_death": 72000, "minecraft:damage_taken": 100 }, "minecraft:killed_by": {} } }),
  );
  writeFileSync(
    path.join(save, "advancements", "u.json"),
    JSON.stringify({ "minecraft:story/root": { done: true }, "minecraft:recipes/misc/stick": { done: true }, "minecraft:nether/root": { done: true } }),
  );
  const log: string[] = [];
  log.push("[27Dec2026 00:00:01.000] [Server thread/INFO] [net.minecraft.server.MinecraftServer/]: Saving chunks for level 'ServerLevel[TEST WORLD]'/minecraft:overworld");
  if (opts.lanLine !== undefined) log.push(opts.lanLine);
  if (opts.commandLine !== undefined) log.push(opts.commandLine);
  if (opts.lanLine === undefined && opts.commandLine === undefined) {
    log.push("[27Dec2026 00:05:00.000] [Server thread/INFO] [spore-path-throttle/]: spore-path-throttle: reusing path (age=1 ticks, target=BlockPos{x=1, y=2, z=3} vs requested within 2.0 blocks, mob=com.Harbinger.Spore.x)");
  }
  writeFileSync(path.join(root, "logs", "latest.log"), `${log.join("\n")}\n`);
  return root;
}

test("readNbt decodes the named root compound", () => {
  const buf = gzipSync(rootNbt([[10, "Data", compound([[8, "LevelName", str("X")], [1, "hardcore", i8(1)]])]]));
  const { value } = readNbt(gunzipSync(buf));
  const data = (value as Record<string, NbtValue>)["Data"] as Record<string, NbtValue>;
  assert.equal(data["LevelName"], "X");
  assert.equal(data["hardcore"], 1);
});

test("clean hardcore world → verdict clean, no indicators", () => {
  const inst = makeInstance({});
  const report = auditWorldLegitimacy(inst);
  const save = report.saves.find((s) => s.save === "TEST WORLD");
  assert.ok(save !== undefined);
  assert.equal(save.verdict, "clean");
  assert.equal(save.hardcore, 1);
  assert.equal(save.allow_commands, 0);
  assert.equal(save.player?.health, 20);
  assert.equal(save.real_advancements, 2);
  assert.deepEqual(save.nether_end_advancements, ["minecraft:nether/root"]);
  assert.equal(report.log_signals.lan_sessions.length, 0);
});

test("LAN line in a hardcore world is reported and attributed to the world", () => {
  const inst = makeInstance({
    lanLine: "[27Dec2026 00:02:00.000] [Render thread/INFO] [net.minecraft.client.server.IntegratedServer/]: Started serving on 59079",
  });
  const report = auditWorldLegitimacy(inst);
  assert.equal(report.log_signals.lan_sessions.length, 1);
  assert.equal(report.log_signals.lan_sessions[0]?.world, "TEST WORLD");
  const save = report.saves.find((s) => s.save === "TEST WORLD");
  assert.equal(save?.verdict, "tamper-indicator");
  assert.ok((save?.tamper_indicators ?? []).some((t) => t.startsWith("LAN opened")));
});

test("player command feedback in a hardcore world is a tamper indicator; commands in a non-hardcore save are not", () => {
  const inst = makeInstance({
    commandLine: "[27Dec2026 00:03:00.000] [Server thread/INFO] [net.minecraft.server.MinecraftServer/]: [Nonobo472: Set own game mode to Creative Mode]",
  });
  const report = auditWorldLegitimacy(inst);
  assert.equal(report.log_signals.game_mode_changes.length, 1);
  const save = report.saves.find((s) => s.save === "TEST WORLD");
  assert.equal(save?.verdict, "tamper-indicator");

  const creative = makeInstance({ hardcore: 0, allowCommands: 1, gameType: 1, commandLine: "[27Dec2026 00:03:00.000] [Server thread/INFO] [net.minecraft.server.MinecraftServer/]: [Nonobo472: Set the time to 1000]" });
  const rep2 = auditWorldLegitimacy(creative);
  const s2 = rep2.saves.find((s) => s.save === "TEST WORLD");
  assert.equal(s2?.verdict, "unknown");
  assert.equal(s2?.tamper_indicators.length, 0);
  assert.equal(rep2.log_signals.time_changes.length, 1);
});

test("allowCommands=1 or creative playerdata on a hardcore world is an indicator", () => {
  const inst = makeInstance({ allowCommands: 1, gameType: 1 });
  const report = auditWorldLegitimacy(inst);
  const save = report.saves.find((s) => s.save === "TEST WORLD");
  assert.equal(save?.verdict, "tamper-indicator");
  assert.ok((save?.tamper_indicators ?? []).some((t) => t.includes("allowCommands=1")));
  assert.ok((save?.tamper_indicators ?? []).some((t) => t.includes("GameType=1")));
});
