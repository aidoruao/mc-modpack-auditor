import { homedir } from "node:os";
import path from "node:path";
import { dirExists, fileExists, listDirSorted } from "./util.ts";

/**
 * Launcher-agnostic instance discovery (read-only).
 *
 * Every launcher keeps a game directory with the same shape (mods/, config/, logs/,
 * shaderpacks/). Discovery only has to find those directories: the known roots below are
 * conventional locations; a custom root can be added with --launcher-root. Nothing here
 * writes, and a discovered directory can be passed to --instance unchanged.
 */

export interface DiscoveredInstance {
  launcher: string;
  name: string;
  game_dir: string;
  marker: string;
  mods: number;
  has_latest_log: boolean;
}

interface RootSpec {
  launcher: string;
  /** Directory whose children are instances (or a single game dir when children: false). */
  dir: string;
  auto?: () => boolean;
}

function windowsUserHomes(): string[] {
  const homes: string[] = [];
  // WSL / Git Bash view of Windows user profiles.
  const usersRoot = "/mnt/c/Users";
  if (dirExists(usersRoot)) {
    for (const name of listDirSorted(usersRoot)) {
      if (name === "Public" || name === "Default" || name === "Default User" || name === "All Users" || name === "defaultuser0") continue;
      const home = path.join(usersRoot, name);
      if (dirExists(path.join(home, "AppData", "Roaming"))) homes.push(home);
    }
  }
  // Native Windows (Node on win32) or Wine-like layouts.
  const osHome = homedir();
  if (osHome.length > 0 && dirExists(path.join(osHome, "AppData", "Roaming"))) homes.push(osHome);
  return homes;
}

function homeDirs(): string[] {
  const out: string[] = [];
  const osHome = homedir();
  if (osHome.length > 0) out.push(osHome);
  for (const win of windowsUserHomes()) out.push(win);
  return out;
}

function candidateRoots(extraRoots: string[]): RootSpec[] {
  const roots: RootSpec[] = [];
  const seen = new Set<string>();
  const add = (launcher: string, dir: string): void => {
    const key = `${launcher}|${path.resolve(dir)}`;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push({ launcher, dir });
  };

  for (const home of homeDirs()) {
    const appdata = path.join(home, "AppData", "Roaming");
    const localShare = path.join(home, ".local", "share");
    const macSupport = path.join(home, "Library", "Application Support");

    // CurseForge (Overwolf) and the legacy Curse client.
    add("curseforge", path.join(home, "curseforge", "minecraft", "Instances"));
    add("curseforge", path.join(home, "Documents", "Curse", "Minecraft", "Instances"));
    add("curseforge", path.join(home, "curseforge", "minecraft", "Instances"));

    // MultiMC family (Prism, MultiMC, PolyMC): <instance>/minecraft or <instance>/.minecraft.
    add("prism", path.join(appdata, "PrismLauncher", "instances"));
    add("prism", path.join(localShare, "PrismLauncher", "instances"));
    add("prism", path.join(macSupport, "PrismLauncher", "instances"));
    add("multimc", path.join(appdata, "MultiMC", "instances"));
    add("multimc", path.join(localShare, "multimc", "instances"));
    add("polymc", path.join(appdata, "PolyMC", "instances"));
    add("polymc", path.join(localShare, "PolyMC", "instances"));

    // Modrinth App: <profile>/mods, profile.json.
    add("modrinth", path.join(appdata, "ModrinthApp", "profiles"));
    add("modrinth", path.join(localShare, "ModrinthApp", "profiles"));
    add("modrinth", path.join(macSupport, "ModrinthApp", "profiles"));

    // GDLauncher, ATLauncher, Technic.
    add("gdlauncher", path.join(appdata, "gdlauncher_next", "instances"));
    add("gdlauncher", path.join(localShare, "gdlauncher_next", "instances"));
    add("gdlauncher", path.join(appdata, "gdlauncher", "instances"));
    add("atlauncher", path.join(appdata, "ATLauncher", "instances"));
    add("atlauncher", path.join(localShare, "ATLauncher", "instances"));
    add("technic", path.join(appdata, ".technic", "modpacks"));
    add("technic", path.join(localShare, "technic", "modpacks"));

    // Plain .minecraft (vanilla / Forge / NeoForge installed by the official launcher).
    add("vanilla", path.join(appdata, ".minecraft"));
    add("vanilla", path.join(macSupport, "minecraft"));
    add("vanilla", path.join(home, ".minecraft"));
  }

  for (const extra of extraRoots) add("custom", extra);
  return roots;
}

interface ResolvedGameDir {
  dir: string;
  marker: string;
}

/** Return the game directory for an instance folder, or null when it does not look like one. */
function resolveGameDir(candidate: string): ResolvedGameDir | null {
  const markers: Array<[string, string]> = [
    ["minecraftinstance.json", "curseforge"],
    ["instance.cfg", "multimc"],
    ["profile.json", "modrinth"],
    ["instance.json", "atlauncher"],
  ];
  for (const [file, kind] of markers) {
    if (fileExists(path.join(candidate, file))) {
      const nested = [path.join(candidate, "minecraft"), path.join(candidate, ".minecraft")];
      for (const n of nested) {
        if (dirExists(path.join(n, "mods")) || dirExists(path.join(n, "config")) || dirExists(path.join(n, "logs"))) {
          return { dir: n, marker: `${file} (${kind})` };
        }
      }
      if (dirExists(path.join(candidate, "mods"))) return { dir: candidate, marker: `${file} (${kind})` };
      return { dir: candidate, marker: `${file} (${kind})` };
    }
  }
  if (dirExists(path.join(candidate, "mods")) || dirExists(path.join(candidate, "config")) || dirExists(path.join(candidate, "logs"))) {
    return { dir: candidate, marker: "mods/config/logs" };
  }
  return null;
}

function countMods(gameDir: string): number {
  const modsDir = path.join(gameDir, "mods");
  if (!dirExists(modsDir)) return 0;
  let n = 0;
  for (const name of listDirSorted(modsDir)) {
    if (name.endsWith(".jar") || name.endsWith(".jar.disabled")) n += 1;
  }
  return n;
}

function describe(launcher: string, name: string, resolved: ResolvedGameDir): DiscoveredInstance {
  return {
    launcher,
    name,
    game_dir: resolved.dir,
    marker: resolved.marker,
    mods: countMods(resolved.dir),
    has_latest_log: fileExists(path.join(resolved.dir, "logs", "latest.log")),
  };
}

export function discoverInstances(extraRoots: string[] = []): DiscoveredInstance[] {
  const found = new Map<string, DiscoveredInstance>();
  for (const root of candidateRoots(extraRoots)) {
    if (!dirExists(root.dir)) continue;
    // The root itself may be a game dir (vanilla .minecraft), or contain instance folders.
    const self = resolveGameDir(root.dir);
    if (self !== null) {
      const key = path.resolve(self.dir);
      if (!found.has(key)) found.set(key, describe(root.launcher, path.basename(root.dir), self));
    }
    for (const name of listDirSorted(root.dir)) {
      const child = path.join(root.dir, name);
      if (!dirExists(child)) continue;
      const resolved = resolveGameDir(child);
      if (resolved === null) continue;
      // A launcher root that is itself a game dir will already have been added; skip nested matches of itself.
      const key = path.resolve(resolved.dir);
      if (found.has(key)) continue;
      found.set(key, describe(root.launcher, name, resolved));
    }
  }
  return [...found.values()].sort((a, b) => {
    if (a.launcher !== b.launcher) return a.launcher < b.launcher ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.game_dir < b.game_dir ? -1 : a.game_dir > b.game_dir ? 1 : 0;
  });
}

export function renderDiscoveryMarkdown(instances: DiscoveredInstance[]): string {
  const lines: string[] = ["# Discovered Minecraft instances", ""];
  if (instances.length === 0) {
    lines.push("No instances found in the known launcher locations. Pass a game directory directly with `--instance <path>`, or add a root with `--launcher-root <dir>`.");
    return `${lines.join("\n")}\n`;
  }
  for (const inst of instances) {
    lines.push(
      `- **${inst.launcher}** — ${inst.name}: \`${inst.game_dir}\` (marker: ${inst.marker}; mods: ${inst.mods}; logs/latest.log: ${inst.has_latest_log ? "yes" : "no"})`,
    );
  }
  lines.push("");
  lines.push("Pass any `game_dir` above to `--instance <path>`. Launchers discovered: curseforge, prism, multimc, polymc, modrinth, gdlauncher, atlauncher, technic, vanilla, custom.");
  return `${lines.join("\n")}\n`;
}
