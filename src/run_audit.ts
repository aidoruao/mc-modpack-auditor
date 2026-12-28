#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, dirExists } from "./lib/util.ts";
import { loadRules } from "./lib/rules.ts";
import type { KnownPatterns } from "./lib/rules.ts";
import { loadInstanceLogs } from "./lib/instance.ts";
import { discoverInstances, renderDiscoveryMarkdown } from "./lib/launchers.ts";
import { auditLogSanitizer } from "./1_log_sanitizer.ts";
import { auditMixins } from "./2_mixin_inspector.ts";
import { auditThreadForensics } from "./3_thread_forensics.ts";
import { auditSpark } from "./4_spark_auditor.ts";
import { auditForensics } from "./5_forensics_auditor.ts";
import { auditShaders } from "./6_shader_auditor.ts";
import { auditGlTrace } from "./7_gl_trace_auditor.ts";
import { auditWorldLegitimacy } from "./8_world_legitimacy_auditor.ts";
import { renderReportMarkdown } from "./lib/markdown.ts";
import type { AuditReport } from "./lib/report.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const TOOL_NAME = "mc-modpack-auditor";
const TOOL_VERSION = "1.7.1";
const SCHEMA_VERSION = "1.7.0";

interface CliOptions {
  instance: string | null;
  liveDump: boolean;
  json: boolean;
  outDir: string;
  profilePaths: string[];
  includeArchived: boolean;
  discover: boolean;
  localDir: string;
  launcherRoots: string[];
  help: boolean;
  error: string | null;
}

function usage(): string {
  return [
    `Usage: node src/run_audit.ts --instance <path> [--live-dump] [--json] [--out <dir>] [--profile <file>] [--include-archived]`,
    "",
    "Options:",
    "  --instance <path>  Path to a modded Minecraft instance directory (read-only)",
    "  --live-dump        Locate a running Java process with `jps -l` and capture `jcmd <pid> Thread.print`",
    "  --json             Print the deterministic JSON report to stdout instead of Markdown",
    "  --out <dir>        Directory for audit-report.md / audit-report.json (default: ./reports)",
    "  --profile <file>   Spark profiler export to summarize (.sparkprofile protobuf or JSON, repeatable); when given, auto-discovery in config/spark, spark and logs is skipped",
    "  --include-archived Also scan logs/*.log.gz for KubeJS [FORENSICS] records (Stage 5) and [GL_FORENSICS] records (Stage 7)",
    "  --local <dir>      Local overlay directory (default: <repo>/local); its patterns.json is merged over rules/known_patterns.json when present",
    "  --discover         List Minecraft instances found in the known launcher locations (CurseForge, Prism, MultiMC, PolyMC, Modrinth, GDLauncher, ATLauncher, Technic, .minecraft) and exit",
    "  --launcher-root <dir>  Extra directory to scan with --discover (repeatable)",
    "  --help             Show this help",
  ].join("\n");
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    instance: null,
    liveDump: false,
    json: false,
    outDir: "",
    profilePaths: [],
    includeArchived: false,
    discover: false,
    localDir: "",
    launcherRoots: [],
    help: false,
    error: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--live-dump") {
      options.liveDump = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--include-archived") {
      options.includeArchived = true;
    } else if (arg === "--local") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--local requires a directory argument";
        break;
      }
      options.localDir = value;
      i += 1;
    } else if (arg === "--discover") {
      options.discover = true;
    } else if (arg === "--launcher-root") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--launcher-root requires a directory argument";
        break;
      }
      options.launcherRoots.push(value);
      i += 1;
    } else if (arg === "--instance") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--instance requires a path argument";
        break;
      }
      options.instance = value;
      i += 1;
    } else if (arg === "--out") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--out requires a directory argument";
        break;
      }
      options.outDir = value;
      i += 1;
    } else if (arg === "--profile") {
      const value = argv[i + 1];
      if (value === undefined) {
        options.error = "--profile requires a file argument";
        break;
      }
      options.profilePaths.push(value);
      i += 1;
    } else if (arg.startsWith("--")) {
      options.error = `unknown option: ${arg}`;
      break;
    } else if (options.instance === null) {
      options.instance = arg;
    } else {
      options.error = `unexpected positional argument: ${arg}`;
      break;
    }
  }
  return options;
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
  if (options.discover) {
    const instances = discoverInstances(options.launcherRoots.map((r) => path.resolve(r)));
    process.stdout.write(options.json ? `${canonicalJson(instances)}` : renderDiscoveryMarkdown(instances));
    return 0;
  }
  if (options.instance === null) {
    process.stderr.write(`Error: --instance is required (or use --discover)\n\n${usage()}\n`);
    return 2;
  }

  const instanceDir = path.resolve(options.instance);
  if (!dirExists(instanceDir)) {
    process.stderr.write(`Error: instance directory not found: ${instanceDir}\n`);
    return 2;
  }

  const rulesPath = path.join(REPO_ROOT, "rules", "known_patterns.json");
  const localDir = path.resolve(options.localDir.length > 0 ? options.localDir : path.join(REPO_ROOT, "local"));
  let rules: KnownPatterns;
  try {
    rules = loadRules({ basePath: rulesPath, localPath: path.join(localDir, "patterns.json") }).rules;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: invalid rules file: ${message}\n`);
    return 1;
  }

  const outDir = path.resolve(options.outDir.length > 0 ? options.outDir : path.join(REPO_ROOT, "reports"));
  const logs = loadInstanceLogs(instanceDir);

  const logSummary = auditLogSanitizer(instanceDir, rules, logs.latest_log);
  const mixinSummary = await auditMixins(instanceDir, rules);
  const threadSummary = await auditThreadForensics(instanceDir, rules, logs, {
    liveDump: options.liveDump,
    outDir,
  });
  const sparkSummary = auditSpark(instanceDir, rules, { profilePaths: options.profilePaths });
  const forensicsSummary = auditForensics(instanceDir, { includeArchived: options.includeArchived });
  const shaderSummary = await auditShaders(instanceDir, {
    latest_log_text: logs.latest_log.exists ? logs.latest_log.text : null,
  });
  const glTraceSummary = auditGlTrace(instanceDir, {
    include_archived: options.includeArchived,
    latest_log_text: logs.latest_log.exists ? logs.latest_log.text : null,
  });

  const criticalFindings: string[] = [];
  const warnings: string[] = [];

  if (logSummary.root_cause !== null) {
    const rc = logSummary.root_cause;
    if (rc.injection_failure !== null) {
      const f = rc.injection_failure;
      criticalFindings.push(
        `Log root cause: ${rc.kind} at line ${rc.line}; ${f.handler} in ${f.mixin_config}:${f.mixin_class} from mod ${f.mod_id} failed injection check (${f.succeeded}/${f.required} succeeded)`,
      );
    } else {
      criticalFindings.push(`Log root cause: ${rc.kind} at line ${rc.line}`);
    }
  }
  if (mixinSummary.collisions.active_count > 0) {
    const criticalActive = mixinSummary.collisions.active.filter((c) => c.severity === "critical").length;
    criticalFindings.push(
      `Mixin inspector: ${mixinSummary.collisions.active_count} active collision(s) among enabled jars (${criticalActive} critical)`,
    );
  }
  for (const collision of mixinSummary.collisions.disabled_potential) {
    if (collision.severity === "critical") {
      warnings.push(
        `Mixin inspector: disabled-jar collision would be critical if re-enabled: ${collision.target_class}#${collision.target_method} ${collision.annotation} (${collision.collision_selector})`,
      );
    }
  }
  if (threadSummary.decoupled_hang.detected) {
    criticalFindings.push("Thread forensics: decoupled Render/Server thread hang detected");
  }
  for (const check of sparkSummary.jvm.checks) {
    if (check.status === "fail") warnings.push(`JVM check ${check.id} failed: ${check.detail}`);
    else if (check.status === "warn") warnings.push(`JVM check ${check.id} warning: ${check.detail}`);
  }
  if (forensicsSummary.telemetry.malformed_lines > 0) {
    warnings.push(`Forensics: ${forensicsSummary.telemetry.malformed_lines} malformed [FORENSICS] line(s) in logs`);
  }
  if (forensicsSummary.starter_kits.total_unresolved > 0) {
    warnings.push(`Forensics: ${forensicsSummary.starter_kits.total_unresolved} starter-kit item id(s) not found in the dumped item registry`);
  }
  if (shaderSummary.gl_errors.total > 0) {
    const disabledErrors = shaderSummary.gl_errors.errors_by_shader_state.disabled;
    const enabledErrors = shaderSummary.gl_errors.errors_by_shader_state.enabled;
    const unknownErrors = shaderSummary.gl_errors.errors_by_shader_state.unknown;
    if (shaderSummary.any_errors_with_shaders_disabled) {
      warnings.push(
        `Shader pipeline: ${shaderSummary.gl_errors.total} GL_INVALID_OPERATION error(s) in logs/latest.log; ${disabledErrors} occurred in segments where shaders were disabled, ${enabledErrors} with a shaderpack active${unknownErrors > 0 ? `, ${unknownErrors} before the first Iris state line` : ""}`,
      );
    } else {
      warnings.push(`Shader pipeline: ${shaderSummary.gl_errors.total} GL_INVALID_OPERATION error(s) in logs/latest.log`);
    }
  }
  if (shaderSummary.render_hooks.depth_blit_candidates.length > 0) {
    const candidates = shaderSummary.render_hooks.depth_blit_candidates
      .slice(0, 5)
      .map((call) => `${call.jar}:${call.class}#${call.method}`)
      .join(", ");
    warnings.push(
      `Shader pipeline: ${shaderSummary.render_hooks.depth_blit_candidates.length} depth-mask blit call(s) found statically (candidates: ${candidates})`,
    );
  }

  const worldLegitimacy = auditWorldLegitimacy(instanceDir);
  for (const save of worldLegitimacy.saves) {
    if (save.verdict === "tamper-indicator") {
      warnings.push(`World legitimacy: ${save.save} shows tamper indicator(s): ${save.tamper_indicators.join("; ")}`);
    }
  }
  if (glTraceSummary.malformed_lines > 0) {
    warnings.push(`GL trace: ${glTraceSummary.malformed_lines} malformed [GL_FORENSICS] line(s) in scanned logs`);
  }
  if (glTraceSummary.traces.length > 0) {
    const callers = Object.entries(glTraceSummary.by_caller_mod)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    const mutators = Object.entries(glTraceSummary.by_mutator_mod)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    warnings.push(
      `GL trace: ${glTraceSummary.traces.length} unique GL error trace(s); callers: ${callers.length === 0 ? "none" : callers}; mutators: ${mutators.length === 0 ? "none" : mutators}`,
    );
  }

  const report: AuditReport = {
    schema_version: SCHEMA_VERSION,
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    instance: { name: path.basename(instanceDir), path: instanceDir },
    summary: { critical_findings: criticalFindings, warnings },
    log_sanitizer: logSummary,
    mixin_inspector: mixinSummary,
    thread_forensics: threadSummary,
    spark_auditor: sparkSummary,
    forensics: forensicsSummary,
    shader_pipeline: shaderSummary,
    gl_trace: glTraceSummary,
    world_legitimacy: worldLegitimacy,
  };

  const jsonText = canonicalJson(report);
  const markdownText = renderReportMarkdown(report);

  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "audit-report.json"), jsonText, { encoding: "utf8" });
    writeFileSync(path.join(outDir, "audit-report.md"), markdownText, { encoding: "utf8" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: could not write reports to ${outDir}: ${message}\n`);
    return 1;
  }

  process.stdout.write(options.json ? jsonText : markdownText);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`Error: audit failed: ${message}\n`);
  process.exitCode = 1;
}
