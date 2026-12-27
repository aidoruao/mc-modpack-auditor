import { existsSync, readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { dirExists, listDirSorted, readTextFileOrNull } from "./lib/util.ts";
import { nbtNumber, nbtRecord, nbtString, readNbtFile } from "./lib/nbt.ts";
import type { NbtValue } from "./lib/nbt.ts";


/**
 * Stage 8 — world legitimacy & survival record (read-only).
 *
 * Reads every save under <instance>/saves/ and the log archive and reports the
 * signals that show whether a hardcore world was played straight:
 *   - level.dat / level.dat_old: hardcore, allowCommands, GameType, Difficulty, LevelName
 *   - playerdata/<uuid>.dat: playerGameType, abilities (instabuild/mayfly/invulnerable), health, food, xp
 *   - stats/<uuid>.json + advancements/<uuid>.json: deaths, killed_by, play time, real advancements, Nether/End
 *   - level.dat GameRules: the sensitive rules vs the vanilla defaults
 *   - logs: "Started serving on <port>" (LAN), player command feedback `[Player: ...]`,
 *     "Unknown or incomplete command"/"Incorrect argument for command", "Set own game mode", "Set the time"
 * Each signal is attributed to the world named in the most recent `ServerLevel[<name>]` line before it.
 *
 * Findings per save: if any indicator fires on a hardcore world, `tamper_indicators` lists it;
 * `verdict` is "tamper-indicator", "clean" or "unknown" (no level.dat).
 */

export interface WorldLegitimacySave {
  save: string;
  level_name: string | null;
  hardcore: number | null;
  allow_commands: number | null;
  game_type: number | null;
  difficulty: number | null;
  difficulty_locked: number | null;
  day_time: number | null;
  time: number | null;
  last_played_ms: number | null;
  level_changed_since_old: boolean | null;
  player: {
    game_type: number | null;
    health: number | null;
    food: number | null;
    xp_level: number | null;
    xp_total: number | null;
    pos: number[];
    instabuild: number | null;
    mayfly: number | null;
    invulnerable: number | null;
  } | null;
  stats: {
    play_time_ticks: number | null;
    time_since_death_ticks: number | null;
    deaths: number | null;
    damage_taken: number | null;
    mob_kills: number | null;
    killed_by: string[];
  } | null;
  real_advancements: number;
  nether_end_advancements: string[];
  gamerule_anomalies: string[];
  tamper_indicators: string[];
  verdict: "clean" | "tamper-indicator" | "unknown";
}

export interface LogSignal {
  file: string;
  timestamp: string;
  world: string | null;
  detail: string;
}

export interface WorldLegitimacyReport {
  saves: WorldLegitimacySave[];
  log_signals: {
    lan_sessions: LogSignal[];
    player_commands: LogSignal[];
    command_errors: LogSignal[];
    game_mode_changes: LogSignal[];
    time_changes: LogSignal[];
  };
  notes: string[];
}

/** Vanilla defaults for the GameRules that a performance/comfort cheat usually flips. */
const SENSITIVE_GAMERULES: Record<string, number | boolean> = {
  keepInventory: false,
  doMobSpawning: true,
  doDaylightCycle: true,
  doWeatherCycle: true,
  doFireTick: true,
  doImmediateRespawn: false,
  naturalRegeneration: true,
  mobGriefing: true,
  doInsomnia: true,
  disableRaids: false,
  randomTickSpeed: 3,
  spawnRadius: 10,
  maxEntityCramming: 24,
  playersSleepingPercentage: 100,
};

function num(v: NbtValue | undefined): number | null {
  return nbtNumber(v);
}

function readLevel(file: string): { raw: Record<string, NbtValue> } | null {
  if (!existsSync(file)) return null;
  try {
    return { raw: nbtRecord(readNbtFile(file).value) };
  } catch {
    return null;
  }
}

function levelBrief(raw: Record<string, NbtValue>): {
  level_name: string | null;
  hardcore: number | null;
  allow_commands: number | null;
  game_type: number | null;
  difficulty: number | null;
  difficulty_locked: number | null;
  day_time: number | null;
  time: number | null;
  last_played_ms: number | null;
} {
  const data = nbtRecord(raw["Data"] ?? raw);
  return {
    level_name: nbtString(data["LevelName"]),
    hardcore: num(data["hardcore"]),
    allow_commands: num(data["allowCommands"]),
    game_type: num(data["GameType"]),
    difficulty: num(data["Difficulty"]),
    difficulty_locked: num(data["DifficultyLocked"]),
    day_time: num(data["DayTime"]),
    time: num(data["Time"]),
    last_played_ms: num(data["LastPlayed"]),
  };
}

function readPlayerData(file: string): WorldLegitimacySave["player"] {
  try {
    const v = nbtRecord(readNbtFile(file).value);
    const ab = nbtRecord(v["abilities"]);
    const pos = Array.isArray(v["Pos"]) ? (v["Pos"] as NbtValue[]).map((x) => (typeof x === "number" ? Math.round(x * 100) / 100 : 0)) : [];
    return {
      game_type: num(v["playerGameType"]),
      health: num(v["Health"]),
      food: num(v["FoodLevel"] ?? v["foodLevel"]),
      xp_level: num(v["XpLevel"]),
      xp_total: num(v["XpTotal"]),
      pos,
      instabuild: num(ab["instabuild"]),
      mayfly: num(ab["mayfly"]),
      invulnerable: num(ab["invulnerable"]),
    };
  } catch {
    return null;
  }
}

function readStats(file: string): WorldLegitimacySave["stats"] {
  const text = readTextFileOrNull(file);
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const stats = nbtRecord((parsed as { stats?: NbtValue } | null)?.stats as NbtValue | undefined);
  const custom = nbtRecord(stats["minecraft:custom"]);
  const killedBy = nbtRecord(stats["minecraft:killed_by"]);
  return {
    play_time_ticks: num(custom["minecraft:play_time"]),
    time_since_death_ticks: num(custom["minecraft:time_since_death"]),
    deaths: num(custom["minecraft:deaths"]),
    damage_taken: num(custom["minecraft:damage_taken"]),
    mob_kills: num(custom["minecraft:mob_kills"]),
    killed_by: Object.keys(killedBy).sort(),
  };
}

function readAdvancements(file: string): { real: number; netherEnd: string[] } {
  const text = readTextFileOrNull(file);
  if (text === null) return { real: 0, netherEnd: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { real: 0, netherEnd: [] };
  }
  let real = 0;
  const netherEnd: string[] = [];
  for (const key of Object.keys(parsed as Record<string, unknown>).sort()) {
    const entry = (parsed as Record<string, { done?: boolean }>)[key];
    if (entry?.done !== true) continue;
    if (key.includes(":recipes/") || key.includes("/recipes/")) continue;
    real += 1;
    if (key.startsWith("minecraft:nether/") || key.startsWith("minecraft:end/") || key === "minecraft:story/enter_the_nether" || key === "minecraft:story/enter_the_end") {
      netherEnd.push(key);
    }
  }
  return { real, netherEnd };
}

function firstJsonIn(dir: string): string | null {
  if (!dirExists(dir)) return null;
  const names = listDirSorted(dir).filter((n) => n.endsWith(".json"));
  return names.length === 0 ? null : path.join(dir, names[0] ?? "");
}

function firstDatIn(dir: string): string | null {
  if (!dirExists(dir)) return null;
  const names = listDirSorted(dir).filter((n) => n.endsWith(".dat"));
  return names.length === 0 ? null : path.join(dir, names[0] ?? "");
}

function gameruleAnomalies(raw: Record<string, NbtValue>): string[] {
  const data = nbtRecord(raw["Data"] ?? raw);
  const rules = nbtRecord(data["GameRules"]);
  const out: string[] = [];
  for (const key of Object.keys(SENSITIVE_GAMERULES).sort()) {
    const expected = SENSITIVE_GAMERULES[key];
    const value = rules[key];
    if (value === undefined) continue;
    const got = typeof value === "string" ? value.toLowerCase() : String(value);
    if (got !== String(expected)) out.push(`${key}=${String(value)} (vanilla default ${String(expected)})`);
  }
  return out;
}

export function auditWorldLegitimacy(instanceDir: string): WorldLegitimacyReport {
  const notes: string[] = [];
  const savesDir = path.join(instanceDir, "saves");
  const saves: WorldLegitimacySave[] = [];

  if (!dirExists(savesDir)) {
    notes.push("saves/ not found; no world legitimacy audit.");
  } else {
    for (const save of listDirSorted(savesDir)) {
      const dir = path.join(savesDir, save);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      const current = readLevel(path.join(dir, "level.dat"));
      if (current === null) {
        saves.push({
          save,
          level_name: null,
          hardcore: null,
          allow_commands: null,
          game_type: null,
          difficulty: null,
          difficulty_locked: null,
          day_time: null,
          time: null,
          last_played_ms: null,
          level_changed_since_old: null,
          player: null,
          stats: null,
          real_advancements: 0,
          nether_end_advancements: [],
          gamerule_anomalies: [],
          tamper_indicators: [],
          verdict: "unknown",
        });
        continue;
      }
      const brief = levelBrief(current.raw);
      const old = readLevel(path.join(dir, "level.dat_old"));
      let changed: boolean | null = null;
      if (old !== null) {
        const b = levelBrief(old.raw);
        changed =
          b.hardcore !== brief.hardcore ||
          b.allow_commands !== brief.allow_commands ||
          b.game_type !== brief.game_type;
      }
      const player = readPlayerData(firstDatIn(path.join(dir, "playerdata")) ?? "");
      const stats = readStats(firstJsonIn(path.join(dir, "stats")) ?? "");
      const adv = readAdvancements(firstJsonIn(path.join(dir, "advancements")) ?? "");
      const gamerules = gameruleAnomalies(current.raw);

      const indicators: string[] = [];
      if (brief.hardcore === 1) {
        if (brief.allow_commands !== null && brief.allow_commands !== 0) indicators.push(`level.dat allowCommands=${brief.allow_commands}`);
        if (brief.game_type !== null && brief.game_type !== 0) indicators.push(`level.dat GameType=${brief.game_type}`);
        if (changed === true) indicators.push("level.dat differs from level.dat_old (hardcore/allowCommands/GameType)");
        if (player !== null) {
          if (player.game_type !== null && player.game_type !== 0 && player.game_type !== 3) indicators.push(`playerdata playerGameType=${player.game_type}`);
          // spectator (3) is the vanilla hardcore post-death state; mayfly/invulnerable are normal then
          if (player.game_type !== 3) {
            if (player.instabuild === 1) indicators.push("playerdata abilities.instabuild=1");
            if (player.mayfly === 1) indicators.push("playerdata abilities.mayfly=1");
            if (player.invulnerable === 1) indicators.push("playerdata abilities.invulnerable=1");
          }
        }
      }
      saves.push({
        save,
        ...brief,
        level_changed_since_old: changed,
        player,
        stats,
        real_advancements: adv.real,
        nether_end_advancements: adv.netherEnd,
        gamerule_anomalies: gamerules,
        tamper_indicators: indicators,
        verdict: indicators.length > 0 ? "tamper-indicator" : brief.hardcore === 1 ? "clean" : "unknown",
      });
    }
  }

  // ---- logs: LAN + command feedback, attributed to the world named in the preceding ServerLevel[...] line
  const logSignals: WorldLegitimacyReport["log_signals"] = {
    lan_sessions: [],
    player_commands: [],
    command_errors: [],
    game_mode_changes: [],
    time_changes: [],
  };
  const logsDir = path.join(instanceDir, "logs");
  const logFiles: string[] = [];
  if (dirExists(logsDir)) {
    for (const name of listDirSorted(logsDir)) {
      if (name === "latest.log" || name.endsWith(".log.gz")) logFiles.push(path.join(logsDir, name));
    }
  }
  for (const file of logFiles) {
    let text: string;
    try {
      const raw = readFileSync(file);
      text = file.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
    } catch {
      notes.push(`could not read log ${path.basename(file)}`);
      continue;
    }
    const base = path.basename(file);
    let world: string | null = null;
    let lastWorld: string | null = null;
    for (const line of text.split(/\r?\n/)) {
      const w = /ServerLevel\[([^\]]+)\]/.exec(line);
      if (w !== null && w[1] !== undefined) {
        world = w[1];
        lastWorld = w[1];
        continue;
      }
      const tsMatch = /^\[(\d{2}[A-Za-z]{3}\d{4} \d{2}:\d{2}:\d{2}(?:\.\d+)?|\d{2}:\d{2}:\d{2})\]\s*(?:\S+\s+)?/.exec(line);
      const ts = tsMatch !== null ? (tsMatch[1] ?? "") : "";
      if (line.includes("Started serving on ")) {
        const m = /Started serving on (\d+)/.exec(line);
        logSignals.lan_sessions.push({ file: base, timestamp: ts, world: world ?? lastWorld, detail: `port ${m?.[1] ?? "?"}` });
        continue;
      }
      if (line.includes("ChatComponent") || line.includes("RENDER_FORENSICS") || line.includes("FORENSICS")) continue;
      const player = /MinecraftServer\/\]: \[([A-Za-z0-9_]{1,16}): ([^\]]+)\]/.exec(line);
      if (player !== null && player[1] !== undefined && player[2] !== undefined) {
        const detail = player[2];
        const sig = { file: base, timestamp: ts, world: world ?? lastWorld, detail: `${player[1]}: ${detail}` };
        if (/^Set own game mode/i.test(detail) || /^Set .*'s game mode/i.test(detail) || /game mode/i.test(detail)) {
          logSignals.game_mode_changes.push(sig);
        } else if (/^Set the time/i.test(detail)) {
          logSignals.time_changes.push(sig);
        } else {
          logSignals.player_commands.push(sig);
        }
        continue;
      }
      if (/MinecraftServer\/\]: (Incorrect argument for command|Unknown or incomplete command|.*<--\[HERE\])/.test(line)) {
        logSignals.command_errors.push({ file: base, timestamp: ts, world: world ?? lastWorld, detail: line.slice(-140) });
      }
    }
  }

  // ---- cross-check: a hardcore save whose world has player commands / LAN is an indicator too
  const byWorld = new Map<string, WorldLegitimacySave>();
  for (const s of saves) byWorld.set(s.save, s);
  for (const sig of logSignals.player_commands) {
    const save = sig.world === null ? undefined : byWorld.get(sig.world);
    if (save === undefined || save.hardcore !== 1) continue;
    save.tamper_indicators.push(`player command in log ${sig.file} ${sig.timestamp}: ${sig.detail}`);
    save.verdict = "tamper-indicator";
  }
  for (const sig of logSignals.game_mode_changes) {
    const save = sig.world === null ? undefined : byWorld.get(sig.world);
    if (save === undefined || save.hardcore !== 1) continue;
    save.tamper_indicators.push(`game mode change in log ${sig.file} ${sig.timestamp}: ${sig.detail}`);
    save.verdict = "tamper-indicator";
  }
  for (const sig of logSignals.time_changes) {
    const save = sig.world === null ? undefined : byWorld.get(sig.world);
    if (save === undefined || save.hardcore !== 1) continue;
    save.tamper_indicators.push(`time change in log ${sig.file} ${sig.timestamp}: ${sig.detail}`);
    save.verdict = "tamper-indicator";
  }
  for (const sig of logSignals.lan_sessions) {
    const save = sig.world === null ? undefined : byWorld.get(sig.world);
    if (save === undefined || save.hardcore !== 1) continue;
    save.tamper_indicators.push(`LAN opened in log ${sig.file} ${sig.timestamp} (${sig.detail}) — check for Allow Commands`);
    save.verdict = "tamper-indicator";
  }
  for (const s of saves) {
    if (s.tamper_indicators.length > 0) s.verdict = "tamper-indicator";
  }

  return { saves, log_signals: logSignals, notes: notes.sort() };
}
