import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirExists, fileExists, isRecord, listDirSorted, readTextFileOrNull, byteLength } from "./lib/util.ts";
import { parseLogText, parseLogLine } from "./lib/logline.ts";

export interface ForensicsHurtEvent {
  timestamp: string | null;
  victim_type: string;
  victim_name: string;
  attacker_type: string | null;
  attacker_pos: [number, number, number] | null;
  distance: number | null;
  damage_amount: number | null;
  health_after: number | null;
  mainhand: string | null;
  offhand: string | null;
}

export interface ForensicsDeathEvent {
  timestamp: string | null;
  victim_type: string;
  victim_name: string;
  victim_pos: [number, number, number] | null;
  damage_type: string | null;
  attacker_type: string | null;
  attacker_pos: [number, number, number] | null;
  distance: number | null;
}

export interface ForensicsThreatSpawn {
  timestamp: string | null;
  entity_type: string;
  pos: [number, number, number] | null;
  nearest_player_dist: number | null;
}

export interface ForensicsTelemetry {
  sources: Array<{ file: string; exists: boolean; bytes: number; lines: number }>;
  lines_with_prefix: number;
  parsed_records: number;
  malformed_lines: number;
  hurt: {
    total: number;
    by_victim_type: Record<string, number>;
    by_attacker_type: Record<string, number>;
    distance: { min: number | null; max: number | null; avg: number | null };
    total_damage: number;
    player_events: ForensicsHurtEvent[];
  };
  deaths: ForensicsDeathEvent[];
  threat_spawns: {
    total: number;
    by_entity_type: Record<string, number>;
    closest_player_dist: number | null;
  };
}

export interface SaveForensics {
  save: string;
  has_deathbackup: boolean;
  deathbackup_file_count: number;
  latest_backup: { file: string; bytes: number } | null;
  stats_present: boolean;
  deaths: number | null;
  damage_taken: number | null;
  damage_blocked_by_shield: number | null;
  killed_by: Record<string, number>;
  top_used: Array<{ id: string; count: number }>;
}

export interface RegistryDumpSummary {
  dump_dir: string;
  exists: boolean;
  root_entries: string[];
  item_registry_source: string | null;
  item_registry_entries: number | null;
  registries_written: number | null;
}

export interface KitFileValidation {
  file: string;
  lines: number;
  items: number;
  duplicate_keys: string[];
  unbalanced_lines: number[];
  unresolved_ids: Array<{ slot: string; id: string }>;
}

export interface KitValidationSummary {
  kits_directory: string;
  exists: boolean;
  kit_files: KitFileValidation[];
  total_unresolved: number;
  item_registry_source: string | null;
}

export interface ForensicsReport {
  notes: string[];
  telemetry: ForensicsTelemetry;
  saves: SaveForensics[];
  registry_dump: RegistryDumpSummary;
  starter_kits: KitValidationSummary;
}

const FORENSICS_PREFIX = "[FORENSICS] ";

function toStringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function toFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toPosOrNull(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const a = toFiniteNumberOrNull(value[0]);
  const b = toFiniteNumberOrNull(value[1]);
  const c = toFiniteNumberOrNull(value[2]);
  if (a === null || b === null || c === null) return null;
  return [a, b, c];
}

function sortedCounts(counts: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of [...counts.keys()].sort()) out[key] = counts.get(key) ?? 0;
  return out;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Order Death Backup files by their YYYYMMDDHHMMSS filename timestamp, then by relative path. */
function deathbackupSortKey(relPath: string): string {
  const base = relPath.slice(relPath.lastIndexOf("/") + 1);
  const stem = base.endsWith(".txt") ? base.slice(0, -4) : base;
  const stamp = /^\d{14}$/.test(stem) ? stem : "";
  return `${stamp}\u0000${relPath}`;
}

interface ForensicsLine {
  timestamp: string | null;
  raw_json: string;
}

function scanLogText(text: string): { lines_with_prefix: number; malformed: number; records: ForensicsLine[] } {
  let linesWithPrefix = 0;
  let malformed = 0;
  const records: ForensicsLine[] = [];
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = (lines[i] ?? "").replace(/\r$/, "");
    const idx = rawLine.indexOf(FORENSICS_PREFIX);
    if (idx < 0) continue;
    linesWithPrefix += 1;
    const payload = rawLine.slice(idx + FORENSICS_PREFIX.length).trim();
    const parsedTimestamp = parseLogLine(rawLine, i + 1).timestamp;
    if (payload.length === 0) {
      malformed += 1;
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(payload);
      if (!isRecord(parsed) || typeof parsed.event !== "string") {
        malformed += 1;
        continue;
      }
      records.push({ timestamp: parsedTimestamp, raw_json: payload });
    } catch {
      malformed += 1;
    }
  }
  return { lines_with_prefix: linesWithPrefix, malformed, records };
}

function safeJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function kindOf(record: Record<string, unknown>): string {
  return typeof record.event === "string" ? record.event : "";
}

export function auditForensics(
  instanceDir: string,
  options: { includeArchived: boolean } = { includeArchived: false },
): ForensicsReport {
  const notes: string[] = [];
  const logsDir = path.join(instanceDir, "logs");

  // ---- 1. KubeJS [FORENSICS] telemetry -----------------------------------
  const sources: ForensicsTelemetry["sources"] = [];
  const records: ForensicsLine[] = [];
  let linesWithPrefix = 0;
  let malformed = 0;

  const latestPath = path.join(logsDir, "latest.log");
  const latestText = readTextFileOrNull(latestPath);
  if (latestText !== null) {
    const scan = scanLogText(latestText);
    sources.push({ file: "logs/latest.log", exists: true, bytes: byteLength(latestText), lines: latestText.split("\n").length, });
    linesWithPrefix += scan.lines_with_prefix;
    malformed += scan.malformed;
    for (const r of scan.records) records.push(r);
  } else {
    sources.push({ file: "logs/latest.log", exists: false, bytes: 0, lines: 0 });
  }

  if (options.includeArchived && dirExists(logsDir)) {
    for (const name of listDirSorted(logsDir)) {
      if (!name.endsWith(".log.gz")) continue;
      const full = path.join(logsDir, name);
      try {
        const decompressed = gunzipSync(readFileSync(full)).toString("utf8");
        const scan = scanLogText(decompressed);
        sources.push({
          file: `logs/${name}`,
          exists: true,
          bytes: byteLength(decompressed),
          lines: decompressed.split("\n").length,
        });
        linesWithPrefix += scan.lines_with_prefix;
        malformed += scan.malformed;
        for (const r of scan.records) records.push(r);
      } catch {
        malformed += 1;
      }
    }
  }

  const hurtTotalByVictim = new Map<string, number>();
  const hurtTotalByAttacker = new Map<string, number>();
  const threatByType = new Map<string, number>();
  const playerHurtEvents: ForensicsHurtEvent[] = [];
  const deathEvents: ForensicsDeathEvent[] = [];
  const threatSpawns: ForensicsThreatSpawn[] = [];
  let hurtTotal = 0;
  let totalDamage = 0;
  let minDist: number | null = null;
  let maxDist: number | null = null;
  let distSum = 0;
  let distCount = 0;
  let closestThreat: number | null = null;

  for (const rec of records) {
    const obj = safeJsonRecord(rec.raw_json);
    if (obj === null) {
      malformed += 1;
      continue;
    }
    const kind = kindOf(obj);
    if (kind === "HURT") {
      hurtTotal += 1;
      const victimType = toStringOrNull(obj.victim_type) ?? "unknown";
      const attackerType = toStringOrNull(obj.attacker_type);
      const distance = toFiniteNumberOrNull(obj.distance);
      const damage = toFiniteNumberOrNull(obj.damage_amount);
      hurtTotalByVictim.set(victimType, (hurtTotalByVictim.get(victimType) ?? 0) + 1);
      const attackerKey = attackerType ?? "unknown";
      hurtTotalByAttacker.set(attackerKey, (hurtTotalByAttacker.get(attackerKey) ?? 0) + 1);
      if (distance !== null) {
        if (minDist === null || distance < minDist) minDist = distance;
        if (maxDist === null || distance > maxDist) maxDist = distance;
        distSum += distance;
        distCount += 1;
      }
      if (damage !== null) totalDamage += damage;
      if (victimType === "minecraft:player") {
        playerHurtEvents.push({
          timestamp: rec.timestamp,
          victim_type: victimType,
          victim_name: toStringOrNull(obj.victim_name) ?? "unknown",
          attacker_type: attackerType,
          attacker_pos: toPosOrNull(obj.attacker_pos),
          distance,
          damage_amount: damage,
          health_after: toFiniteNumberOrNull(obj.health_after),
          mainhand: toStringOrNull(obj.mainhand),
          offhand: toStringOrNull(obj.offhand),
        });
      }
    } else if (kind === "DEATH") {
      deathEvents.push({
        timestamp: rec.timestamp,
        victim_type: toStringOrNull(obj.victim_type) ?? "unknown",
        victim_name: toStringOrNull(obj.victim_name) ?? "unknown",
        victim_pos: toPosOrNull(obj.victim_pos),
        damage_type: toStringOrNull(obj.damage_type),
        attacker_type: toStringOrNull(obj.attacker_type),
        attacker_pos: toPosOrNull(obj.attacker_pos),
        distance: toFiniteNumberOrNull(obj.distance),
      });
    } else if (kind === "THREAT_SPAWN") {
      const entityType = toStringOrNull(obj.entity_type) ?? "unknown";
      const nearest = toFiniteNumberOrNull(obj.nearest_player_dist);
      threatByType.set(entityType, (threatByType.get(entityType) ?? 0) + 1);
      if (nearest !== null && (closestThreat === null || nearest < closestThreat)) closestThreat = nearest;
      threatSpawns.push({
        timestamp: rec.timestamp,
        entity_type: entityType,
        pos: toPosOrNull(obj.pos),
        nearest_player_dist: nearest,
      });
    }
  }

  const telemetry: ForensicsTelemetry = {
    sources,
    lines_with_prefix: linesWithPrefix,
    parsed_records: records.length,
    malformed_lines: malformed,
    hurt: {
      total: hurtTotal,
      by_victim_type: sortedCounts(hurtTotalByVictim),
      by_attacker_type: sortedCounts(hurtTotalByAttacker),
      distance: {
        min: minDist,
        max: maxDist,
        avg: distCount > 0 ? round3(distSum / distCount) : null,
      },
      total_damage: round3(totalDamage),
      player_events: playerHurtEvents,
    },
    deaths: deathEvents,
    threat_spawns: {
      total: threatSpawns.length,
      by_entity_type: sortedCounts(threatByType),
      closest_player_dist: closestThreat,
    },
  };

  // ---- 2. Save telemetry (deathbackup + stats) ----------------------------
  const savesDir = path.join(instanceDir, "saves");
  const saves: SaveForensics[] = [];
  if (dirExists(savesDir)) {
    for (const saveName of listDirSorted(savesDir)) {
      const saveDir = path.join(savesDir, saveName);
      if (!dirExists(saveDir)) continue;

      // Death Backup 5.0 (1.21.1 NeoForge) writes under <world>/data/deathbackup/<lowercase player>/*.txt
      // (observed live: saves/11A ACTIVE/data/deathbackup/nonobo472/20261227191751.txt on 2026-12-27).
      // Older builds / other forks write <world>/deathbackup/*.txt. Scan both; "latest" is the
      // backup with the greatest YYYYMMDDHHMMSS filename timestamp (files without one sort first),
      // with the relative path as the deterministic tie-break.
      const dbFiles: string[] = [];
      const legacyDbDir = path.join(saveDir, "deathbackup");
      if (dirExists(legacyDbDir)) {
        for (const name of listDirSorted(legacyDbDir)) {
          if (name.endsWith(".txt") && fileExists(path.join(legacyDbDir, name))) dbFiles.push(`deathbackup/${name}`);
        }
      }
      const dataDbDir = path.join(saveDir, "data", "deathbackup");
      if (dirExists(dataDbDir)) {
        for (const playerDir of listDirSorted(dataDbDir)) {
          const pdir = path.join(dataDbDir, playerDir);
          if (!dirExists(pdir)) continue;
          for (const name of listDirSorted(pdir)) {
            if (name.endsWith(".txt") && fileExists(path.join(pdir, name))) dbFiles.push(`data/deathbackup/${playerDir}/${name}`);
          }
        }
      }
      dbFiles.sort((a, b) => {
        const ka = deathbackupSortKey(a);
        const kb = deathbackupSortKey(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
      let latestBackup: { file: string; bytes: number } | null = null;
      if (dbFiles.length > 0) {
        const lastName = dbFiles[dbFiles.length - 1];
        if (lastName !== undefined) {
          const text = readTextFileOrNull(path.join(saveDir, lastName)) ?? "";
          latestBackup = { file: lastName, bytes: byteLength(text) };
        }
      }

      const statsDir = path.join(saveDir, "stats");
      let statsPresent = false;
      let deaths: number | null = null;
      let damageTaken: number | null = null;
      let damageShield: number | null = null;
      let killedBy: Record<string, number> = {};
      let topUsed: Array<{ id: string; count: number }> = [];

      if (dirExists(statsDir)) {
        const statsFiles = listDirSorted(statsDir).filter((n) => n.endsWith(".json"));
        const firstStats = statsFiles[0];
        if (firstStats !== undefined) {
          const statsText = readTextFileOrNull(path.join(statsDir, firstStats));
          if (statsText !== null) {
            try {
              const parsed: unknown = JSON.parse(statsText.charCodeAt(0) === 0xfeff ? statsText.slice(1) : statsText);
              if (isRecord(parsed) && isRecord(parsed.stats)) {
                statsPresent = true;
                const stats = parsed.stats;
                const custom = isRecord(stats["minecraft:custom"]) ? stats["minecraft:custom"] : {};
                const killedByRaw = isRecord(stats["minecraft:killed_by"]) ? stats["minecraft:killed_by"] : {};
                const usedRaw = isRecord(stats["minecraft:used"]) ? stats["minecraft:used"] : {};
                deaths = toFiniteNumberOrNull(custom["minecraft:deaths"]);
                damageTaken = toFiniteNumberOrNull(custom["minecraft:damage_taken"]);
                damageShield = toFiniteNumberOrNull(custom["minecraft:damage_blocked_by_shield"]);
                const kb: Record<string, number> = {};
                for (const key of Object.keys(killedByRaw).sort()) {
                  const v = toFiniteNumberOrNull(killedByRaw[key]);
                  if (v !== null) kb[key] = v;
                }
                killedBy = kb;
                const usedList: Array<{ id: string; count: number }> = [];
                for (const key of Object.keys(usedRaw)) {
                  const v = toFiniteNumberOrNull(usedRaw[key]);
                  if (v !== null && v > 0) usedList.push({ id: key, count: v });
                }
                usedList.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
                topUsed = usedList.slice(0, 5);
              }
            } catch {
              // malformed stats JSON: leave nulls
            }
          }
        }
      }

      saves.push({
        save: saveName,
        has_deathbackup: dbFiles.length > 0,
        deathbackup_file_count: dbFiles.length,
        latest_backup: latestBackup,
        stats_present: statsPresent,
        deaths,
        damage_taken: damageTaken,
        damage_blocked_by_shield: damageShield,
        killed_by: killedBy,
        top_used: topUsed,
      });
    }
  }
  if (!saves.some((s) => s.has_deathbackup)) {
    notes.push("No deathbackup .txt files found in any save under deathbackup/ or data/deathbackup/<player>/ (Death Backup creates them on player death).");
  }

  // ---- 3. Registry dump + starter kit cross-check -------------------------
  const dumpDir = path.join(instanceDir, "dump");
  const dumpExists = dirExists(dumpDir);
  const rootEntries = dumpExists ? listDirSorted(dumpDir) : [];
  let itemRegistrySource: string | null = null;
  let itemRegistryEntries: number | null = null;
  let registriesWritten: number | null = null;
  const itemIds = new Set<string>();

  if (dumpExists) {
    for (const rootName of rootEntries) {
      const rootPath = path.join(dumpDir, rootName);
      if (!dirExists(rootPath)) continue;
      const summaryText = readTextFileOrNull(path.join(rootPath, "_summary.txt"));
      if (summaryText !== null) {
        const m = /# Registries written:\s*(\d+)/.exec(summaryText);
        if (m?.[1] !== undefined && registriesWritten === null) registriesWritten = Number(m[1]);
      }
      const entriesPath = path.join(rootPath, "minecraft", "item", "_entries.txt");
      const entriesText = readTextFileOrNull(entriesPath);
      if (entriesText !== null) {
        let count = 0;
        for (const rawLine of entriesText.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (line.length === 0 || line.startsWith("#")) continue;
          const id = line.split(/\s+/)[0];
          if (id !== undefined && id.includes(":")) {
            itemIds.add(id);
            count += 1;
          }
        }
        if (itemRegistrySource === null) {
          itemRegistrySource = path.posix.join("dump", rootName, "minecraft", "item", "_entries.txt");
          itemRegistryEntries = count;
        }
      }
    }
  }

  const registryDump: RegistryDumpSummary = {
    dump_dir: "dump",
    exists: dumpExists,
    root_entries: rootEntries,
    item_registry_source: itemRegistrySource,
    item_registry_entries: itemRegistryEntries,
    registries_written: registriesWritten,
  };
  if (dumpExists && itemRegistrySource === null) {
    notes.push("dump/ exists but no registry_builtin/<ns>/minecraft/item/_entries.txt item registry was found.");
  }
  if (!dumpExists) {
    notes.push("No dump/ directory found (registry_dumper_3000 has not written a dump yet); kit IDs were not cross-checked against a registry.");
  }

  const kitsDir = path.join(instanceDir, "config", "serilum", "starterkit", "kits");
  const kitsExists = dirExists(kitsDir);
  const kitFiles: KitFileValidation[] = [];
  let totalUnresolved = 0;
  if (kitsExists) {
    for (const name of listDirSorted(kitsDir)) {
      if (!name.endsWith(".txt")) continue;
      const text = readTextFileOrNull(path.join(kitsDir, name));
      if (text === null) continue;
      const rawLines = text.split("\n");
      if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
      const seenKeys = new Set<string>();
      const duplicateKeys = new Set<string>();
      const unbalancedLines: number[] = [];
      const unresolved: Array<{ slot: string; id: string }> = [];
      let itemCount = 0;
      for (let i = 0; i < rawLines.length; i += 1) {
        const line = (rawLines[i] ?? "").replace(/\r$/, "");
        const m = /^(.+?)\s*:\s*'(.*)',$/.exec(line);
        if (m === null) continue;
        const key = (m[1] ?? "").trim();
        const value = m[2] ?? "";
        if (seenKeys.has(key)) duplicateKeys.add(key);
        seenKeys.add(key);
        let open = 0;
        let close = 0;
        for (const ch of value) {
          if (ch === "{") open += 1;
          else if (ch === "}") close += 1;
        }
        if (open !== close) unbalancedLines.push(i + 1);
        const idMatch = /id:"([^"]+)"/.exec(value);
        if (idMatch?.[1] !== undefined) {
          itemCount += 1;
          const id = idMatch[1];
          if (itemRegistrySource !== null && !itemIds.has(id)) {
            unresolved.push({ slot: key, id });
          }
        }
      }
      totalUnresolved += unresolved.length;
      kitFiles.push({
        file: name,
        lines: rawLines.length,
        items: itemCount,
        duplicate_keys: [...duplicateKeys].sort(),
        unbalanced_lines: unbalancedLines,
        unresolved_ids: unresolved,
      });
    }
  }

  const starterKits: KitValidationSummary = {
    kits_directory: "config/serilum/starterkit/kits",
    exists: kitsExists,
    kit_files: kitFiles,
    total_unresolved: totalUnresolved,
    item_registry_source: itemRegistrySource,
  };

  return {
    notes: notes.sort(),
    telemetry,
    saves,
    registry_dump: registryDump,
    starter_kits: starterKits,
  };
}

// Re-export the log text parser types untouched (kept for consumers).
export { parseLogText };
