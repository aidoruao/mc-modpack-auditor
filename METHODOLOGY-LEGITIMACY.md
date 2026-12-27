# World legitimacy & survival forensics — method

Stage 8 (`src/8_world_legitimacy_auditor.ts`) implements this. Everything is read-only and deterministic
(sorted traversal; no wall-clock values in the report).

## Signals and where they live

| Signal | Source | How it is read | What falsifies "clean" |
|---|---|---|---|
| Hardcore flag | `saves/<world>/level.dat` → `Data.hardcore` | NBT (`src/lib/nbt.ts`, gzip) | `hardcore` ≠ 1 |
| Persistent cheats | `level.dat` → `Data.allowCommands` (and `level.dat_old`) | same | `allowCommands` ≠ 0, or differs old→new |
| World game mode | `level.dat` → `Data.GameType` | same | `GameType` ≠ 0, or differs old→new |
| Player game mode / powers | `playerdata/<uuid>.dat` → `playerGameType`, `abilities.instabuild/mayfly/invulnerable` | NBT | non-survival `playerGameType` (spectator 3 excluded: vanilla hardcore post-death), or creative abilities outside spectator |
| Deaths / killer | `stats/<uuid>.json` → `minecraft:custom.minecraft:deaths`, `minecraft:killed_by` | JSON | a death in a "hardcore ACTIVE" world without a rename is expected; reported |
| Game rules | `level.dat` → `Data.GameRules` | NBT strings | reported as **anomaly**, not tamper: `keepInventory`, `doMobSpawning`, `doDaylightCycle`, `doWeatherCycle`, `doFireTick`, `doImmediateRespawn`, `naturalRegeneration`, `mobGriefing`, `doInsomnia`, `disableRaids`, `randomTickSpeed`, `spawnRadius`, `maxEntityCramming`, `playersSleepingPercentage` compared to vanilla defaults |
| LAN opened | logs: `Started serving on <port>` (IntegratedServer) | line scan of `latest.log` + `*.log.gz` | any LAN opening in a hardcore world → indicator (vanilla has no hardcore check in `ShareToLanScreen`) |
| Commands by the player | logs: server-thread `[…MinecraftServer/]: [<player>: <feedback>]` | regex; leads to `player_commands`, `game_mode_changes`, `time_changes` | any player command feedback in a hardcore world → indicator |
| Command attempts / errors | logs: `Incorrect argument for command` / `Unknown or incomplete command` / `<--[HERE]` | regex | `Incorrect argument` means the command node passed its `.requires(hasPermission(2))` check (Brigadier `parseNodes` skips nodes the source cannot use) — a permission hint; recorded, attributed to the world of the preceding `ServerLevel[...]` line |
| Ops | `saves/<world>/ops.json`, `<instance>/ops.json` | file existence | an ops file is not expected in singleplayer; not currently read beyond existence |
| LAN joiners | `usercache.json`, `joined the game` log lines | file/line scan | extra players would show here |

### Why LAN-with-commands does not leave a level.dat mark (1.21.1, NeoForge 21.1.268)

`ShareToLanScreen` has no hardcore check; `IntegratedServer.publishServer(GameType, boolean allowCheats, int port)`
calls `PlayerList.setAllowCommandsForAllPlayers(allowCheats)` and `LocalPlayer.setPermissionLevel(...)`. That state
is session-only — `level.dat.allowCommands` stays 0. The only trace is the log (`Started serving on …`) plus the
command feedback that the cheat permission then allows. Verified by javap, not assumed.

## What the tool cannot see (declared gaps)

- NBT edits made offline (editing level.dat/playerdata with an external tool and leaving no mismatch with
  `level.dat_old` and no log trace) — only the old/current pair catches some edits.
- Commands typed while permission was **not** granted (rejected as `Unknown or incomplete command` with no
  effect) — recorded as command errors; harmless.
- World-name renames (`10A ACTIVE` → `10A DIED`) are visible only through `LevelName`; the report prints it.
- `command_history.txt` is a 20-line ring buffer shared across all worlds, no timestamps — not used as
  evidence, only as a lead; a per-world fact needs the log line.
- Mods that grant items/powers through server scripts are not commands and look like ordinary gameplay; the
  `hoctopus_start.js` `/dr` grant fails on every new world (`DoctorHasPower=0`) and is reported as a
  command error attributed to the world, not as a tamper indicator.
- A LAN session with `Allow Commands` **off** still shows as `Started serving on` and is currently an
  indicator — open the log's following `[<player>: …]` lines to distinguish (a LAN opening alone is a flag to
  check, not proof of a cheat).

## What would falsify a "clean" verdict

Any of: `level.dat` allowCommands/GameType ≠ 0, a hardcore world whose `level.dat` differs from `level.dat_old`
on those fields, playerdata creative abilities outside spectator, or a log line in that world showing a player
command, a game-mode/time change, or a LAN opening. Each is printed with the file and line.
