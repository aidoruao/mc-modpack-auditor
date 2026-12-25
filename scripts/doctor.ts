#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import path from "node:path";
import { dirExists, fileExists, readTextFileOrNull, runCommand, sha256Hex } from "../src/lib/util.ts";
import { parseRulesJson } from "../src/lib/rules.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const TOOL_NAME = "mc-modpack-auditor";
const TOOL_VERSION = "1.3.0";
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 18;

type CheckStatus = "ok" | "missing" | "warn";

interface CheckResult {
  id: string;
  label: string;
  required: boolean;
  status: CheckStatus;
  detail: string;
  fix: string | null;
}

interface DoctorReport {
  schema_version: string;
  tool: { name: string; version: string };
  environment: {
    platform: string;
    release: string;
    arch: string;
    wsl: boolean;
    distro: string | null;
    node: string;
    cwd: string;
  };
  checks: CheckResult[];
  summary: {
    ok: number;
    missing: number;
    warnings: number;
    ready: boolean;
  };
}

interface CliOptions {
  json: boolean;
  help: boolean;
  error: string | null;
}

function usage(): string {
  return [
    `Usage: node scripts/doctor.ts [--json]`,
    "",
    "Checks that this machine has everything mc-modpack-auditor needs.",
    "",
    "Options:",
    "  --json   Print the machine-readable JSON report (for CI or scripts)",
    "  --help   Show this help",
    "",
    "Exit code 0 when all required tools are present, 1 otherwise.",
  ].join("\n");
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { json: false, help: false, error: null };
  for (const arg of argv) {
    if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg.startsWith("--")) {
      options.error = `unknown option: ${arg}`;
      break;
    } else {
      options.error = `unexpected argument: ${arg}`;
      break;
    }
  }
  return options;
}

function parseVersion(text: string): { major: number; minor: number } | null {
  const match = /^v?(\d+)\.(\d+)/.exec(text.trim());
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
  return { major, minor };
}

function detectWsl(): boolean {
  try {
    const procVersion = readTextFileOrNull("/proc/version");
    return procVersion !== null && procVersion.toLowerCase().includes("microsoft");
  } catch {
    return false;
  }
}

function detectDistro(): string | null {
  try {
    const osRelease = readTextFileOrNull("/etc/os-release");
    if (osRelease === null) return null;
    const match = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osRelease);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

async function probeCommand(command: string, args: string[]): Promise<{ present: boolean; detail: string }> {
  const res = await runCommand(command, args, { timeout: 20_000, maxBuffer: 1024 * 1024 });
  if (res.ok) {
    const first = (res.stdout.trim() || res.stderr.trim()).split(/\r?\n/)[0]?.trim() ?? "";
    return { present: true, detail: first.length > 0 ? first : "available" };
  }
  if (res.error !== null && res.error.includes("ENOENT")) {
    return { present: false, detail: "not found on PATH" };
  }
  const first = (res.stderr.trim() || res.stdout.trim() || res.error || "").split(/\r?\n/)[0]?.trim() ?? "";
  return { present: false, detail: first.length > 0 ? first : "not runnable" };
}

async function checkNode(): Promise<CheckResult> {
  const version = process.versions.node;
  const parsed = parseVersion(version);
  const ok =
    parsed !== null &&
    (parsed.major > MIN_NODE_MAJOR || (parsed.major === MIN_NODE_MAJOR && parsed.minor >= MIN_NODE_MINOR));
  return {
    id: "node",
    label: `Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} (runs the TypeScript directly)`,
    required: true,
    status: ok ? "ok" : "missing",
    detail: ok
      ? `v${version}`
      : `v${version} is too old; this repo relies on Node's native TypeScript type stripping (22.18+)`,
    fix: ok ? null : `Install Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}: run ./setup.sh, or 'nvm install 22'`,
  };
}

async function checkCommand(
  id: string,
  label: string,
  command: string,
  args: string[],
  required: boolean,
  fix: string | null,
): Promise<CheckResult> {
  const probe = await probeCommand(command, args);
  return {
    id,
    label,
    required,
    status: probe.present ? "ok" : required ? "missing" : "warn",
    detail: probe.detail,
    fix: probe.present ? null : fix,
  };
}

async function checkRules(): Promise<CheckResult> {
  const rulesPath = path.join(REPO_ROOT, "rules", "known_patterns.json");
  const text = readTextFileOrNull(rulesPath);
  if (text === null) {
    return {
      id: "rules_catalog",
      label: "rules/known_patterns.json parses",
      required: true,
      status: "missing",
      detail: `file not found: ${rulesPath}`,
      fix: "git checkout rules/known_patterns.json (or re-clone the repository)",
    };
  }
  try {
    const rules = parseRulesJson(text);
    return {
      id: "rules_catalog",
      label: "rules/known_patterns.json parses",
      required: true,
      status: "ok",
      detail: `${rules.log_spam.length} log-spam rule(s), ${rules.profiler.suspects.length} profiler suspect(s), schema v${rules.schema_version}`,
      fix: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      id: "rules_catalog",
      label: "rules/known_patterns.json parses",
      required: true,
      status: "missing",
      detail: `invalid: ${message}`,
      fix: "restore rules/known_patterns.json from git",
    };
  }
}

async function checkEntrypoint(): Promise<CheckResult> {
  const entry = path.join(REPO_ROOT, "src", "run_audit.ts");
  if (!fileExists(entry)) {
    return {
      id: "entrypoint",
      label: "CLI entrypoint runs (src/run_audit.ts --help)",
      required: true,
      status: "missing",
      detail: "src/run_audit.ts not found",
      fix: "re-clone the repository",
    };
  }
  const res = await runCommand(process.execPath, [entry, "--help"], { timeout: 20_000, maxBuffer: 1024 * 1024 });
  if (!res.ok) {
    const first = (res.stderr.trim() || res.error || "").split(/\r?\n/)[0] ?? "failed";
    return {
      id: "entrypoint",
      label: "CLI entrypoint runs (src/run_audit.ts --help)",
      required: true,
      status: "missing",
      detail: `failed: ${first}`,
      fix: "check that Node.js >= 22.18 is the 'node' on PATH",
    };
  }
  const firstLine = res.stdout.trim().split(/\r?\n/)[0] ?? "";
  return {
    id: "entrypoint",
    label: "CLI entrypoint runs (src/run_audit.ts --help)",
    required: true,
    status: "ok",
    detail: firstLine.slice(0, 120),
    fix: null,
  };
}

function checkDevDeps(): CheckResult {
  const tscBin = path.join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
  const exists = dirExists(path.join(REPO_ROOT, "node_modules")) && fileExists(tscBin);
  return {
    id: "dev_dependencies",
    label: "Dev dependencies installed (only needed for `npm run typecheck`)",
    required: false,
    status: exists ? "ok" : "warn",
    detail: exists ? "node_modules/typescript present" : "not installed",
    fix: exists ? null : "Run `npm ci` inside the repo (optional; the audit itself needs no npm packages)",
  };
}

function checkRepoFiles(): CheckResult {
  const required = ["src/run_audit.ts", "src/1_log_sanitizer.ts", "rules/known_patterns.json", "package.json"];
  const missing = required.filter((rel) => !fileExists(path.join(REPO_ROOT, rel)));
  if (missing.length > 0) {
    return {
      id: "repo_files",
      label: "Repository files present",
      required: true,
      status: "missing",
      detail: `missing: ${missing.join(", ")}`,
      fix: "re-clone the repository",
    };
  }
  const packageText = readTextFileOrNull(path.join(REPO_ROOT, "package.json")) ?? "";
  return {
    id: "repo_files",
    label: "Repository files present",
    required: true,
    status: "ok",
    detail: `${required.length} required file(s); package.json sha256 ${sha256Hex(packageText).slice(0, 12)}`,
    fix: null,
  };
}

async function buildReport(): Promise<DoctorReport> {
  const checks: CheckResult[] = [];
  checks.push(await checkNode());
  checks.push(
    await checkCommand("unzip", "unzip (reads mods/*.jar mixin configs)", "unzip", ["-v"], true, "Install unzip: sudo apt-get install -y unzip (or ./setup.sh)"),
  );
  checks.push(
    await checkCommand("zipinfo", "zipinfo (lists mods/*.jar entries)", "zipinfo", ["-h"], true, "Install unzip (provides zipinfo): sudo apt-get install -y unzip (or ./setup.sh)"),
  );
  checks.push(
    await checkCommand(
      "javap",
      "javap from a JDK (parses mixin class annotations)",
      "javap",
      ["-version"],
      true,
      "Install a JDK, e.g. OpenJDK 21: sudo apt-get install -y openjdk-21-jdk-headless (or ./setup.sh)",
    ),
  );
  checks.push(
    await checkCommand("jps", "jps (optional: --live-dump only)", "jps", ["-h"], false, "Install a JDK (comes with javap) to enable --live-dump"),
  );
  checks.push(
    await checkCommand("jcmd", "jcmd (optional: --live-dump only)", "jcmd", ["-h"], false, "Install a JDK (comes with javap) to enable --live-dump"),
  );
  checks.push(await checkCommand("git", "git (optional: updates)", "git", ["--version"], false, "Install git"));
  checks.push(
    await checkCommand("npm", "npm (optional: dev typecheck / npm ci)", "npm", ["--version"], false, "Install npm (comes with Node.js)"),
  );
  checks.push(checkDevDeps());
  checks.push(checkRepoFiles());
  checks.push(await checkRules());
  checks.push(await checkEntrypoint());

  const ok = checks.filter((c) => c.status === "ok").length;
  const missing = checks.filter((c) => c.status === "missing").length;
  const warnings = checks.filter((c) => c.status === "warn").length;

  const wsl = detectWsl();
  const platformName = process.platform === "linux" && wsl ? "linux (WSL2)" : process.platform;

  return {
    schema_version: "1.0.0",
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    environment: {
      platform: platformName,
      release: process.platform === "linux" ? (await readKernelRelease()) : `${process.platform} ${process.arch}`,
      arch: process.arch,
      wsl,
      distro: detectDistro(),
      node: process.versions.node,
      cwd: REPO_ROOT,
    },
    checks,
    summary: { ok, missing, warnings, ready: missing === 0 },
  };
}

async function readKernelRelease(): Promise<string> {
  const procVersion = readTextFileOrNull("/proc/version");
  if (procVersion === null) return process.platform;
  const first = procVersion.split(/\r?\n/)[0]?.trim() ?? "";
  return first.replace(/^Linux version\s+/, "").split(/\s+/).slice(0, 2).join(" ");
}

function renderText(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push(`${report.tool.name} doctor ${report.tool.version}`);
  lines.push(`  environment: ${report.environment.platform} ${report.environment.arch} — ${report.environment.release}`);
  if (report.environment.distro !== null) lines.push(`  distro: ${report.environment.distro}`);
  lines.push(`  node: v${report.environment.node}`);
  lines.push(`  repo: ${report.environment.cwd}`);
  lines.push("");
  for (const check of report.checks) {
    const tag = check.status === "ok" ? "[ OK ]" : check.status === "missing" ? "[FAIL]" : "[WARN]";
    const req = check.required ? "required" : "optional";
    lines.push(`  ${tag} ${check.id} (${req}) — ${check.label}`);
    lines.push(`         ${check.detail}`);
    if (check.fix !== null) lines.push(`         fix: ${check.fix}`);
  }
  lines.push("");
  const summary = report.summary;
  lines.push(
    `result: ${summary.ok} ok, ${summary.missing} missing, ${summary.warnings} warning(s) — ${summary.ready ? "READY" : "NOT READY"}`,
  );
  return `${lines.join("\n")}\n`;
}

function renderJson(report: DoctorReport): string {
  const sorted = JSON.parse(JSON.stringify(report)) as unknown;
  function sortValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => sortValue(item));
    if (typeof value === "object" && value !== null) {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        out[key] = sortValue((value as Record<string, unknown>)[key]);
      }
      return out;
    }
    return value;
  }
  return `${JSON.stringify(sortValue(sorted), null, 2)}\n`;
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  if (options.error !== null) {
    process.stderr.write(`Error: ${options.error}\n\n${usage()}\n`);
    return 2;
  }
  const report = await buildReport();
  if (options.json) process.stdout.write(renderJson(report));
  else process.stdout.write(renderText(report));
  return report.summary.ready ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`Error: doctor failed: ${message}\n`);
  process.exitCode = 1;
}
