import type { AuditReport } from "./report.ts";
import type { MixinCollision } from "../2_mixin_inspector.ts";
import type { ThreadEvent } from "../3_thread_forensics.ts";

function fmtBytes(value: number): string {
  if (value >= 1024 * 1024) return `${value} bytes (${(value / (1024 * 1024)).toFixed(2)} MiB)`;
  if (value >= 1024) return `${value} bytes (${(value / 1024).toFixed(1)} KiB)`;
  return `${value} bytes`;
}

function esc(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function eventLine(event: ThreadEvent | null): string {
  if (event === null) return "none";
  const ts = event.timestamp ?? "no timestamp";
  return `${event.file}:${event.line} [${ts}] [${event.thread}] ${event.message}`;
}

function renderCollision(collision: MixinCollision): string[] {
  const lines: string[] = [];
  lines.push(
    `- **[${collision.severity}] \`${collision.target_class}#${collision.target_method}\` — ${collision.annotation} (${esc(collision.collision_selector)})**`,
  );
  lines.push(`  - ${collision.summary}`);
  for (const p of collision.participants) {
    const explicit = p.explicit_require === null ? "default" : String(p.explicit_require);
    lines.push(
      `  - \`${p.mod_id}\` — jar \`${p.jar}\`${p.disabled ? " (disabled)" : ""}; config \`${p.mixin_config}\`; mixin \`${p.mixin_class}\`; handler \`${p.handler}\`; priority ${p.priority}; require ${p.effective_require} (explicit: ${explicit}); disabled=${String(p.disabled)}`,
    );
  }
  return lines;
}

export function renderReportMarkdown(report: AuditReport): string {
  const lines: string[] = [];
  const log = report.log_sanitizer;
  const mixin = report.mixin_inspector;
  const thread = report.thread_forensics;
  const spark = report.spark_auditor;

  lines.push(`# MC Modpack Auditor Report`);
  lines.push("");
  lines.push(`- Tool: ${report.tool.name} ${report.tool.version}`);
  lines.push(`- Schema: ${report.schema_version}`);
  lines.push(`- Instance: \`${report.instance.path}\``);
  lines.push(`- Instance name: ${report.instance.name}`);
  lines.push("");

  lines.push(`## Summary`);
  lines.push("");
  lines.push(`- Critical findings: ${report.summary.critical_findings.length}`);
  for (const item of report.summary.critical_findings) lines.push(`  - ${item}`);
  lines.push(`- Warnings: ${report.summary.warnings.length}`);
  for (const item of report.summary.warnings) lines.push(`  - ${item}`);
  if (report.summary.critical_findings.length === 0 && report.summary.warnings.length === 0) {
    lines.push("- No findings.");
  }
  lines.push("");

  lines.push(`## 1. Log sanitizer (\`${log.source.file}\`)`);
  lines.push("");
  if (!log.source.exists) {
    lines.push(`- Source not found: \`${log.source.file}\`.`);
  } else {
    lines.push(`- Source: ${fmtBytes(log.source.bytes)}, ${log.source.lines} lines`);
    lines.push(
      `- Spam classified: ${log.totals.spam_lines} lines (${fmtBytes(log.totals.spam_bytes)}); clean: ${log.totals.clean_lines} lines (${fmtBytes(log.totals.clean_bytes)}); patterns matched: ${log.totals.patterns_matched}`,
    );
    lines.push("");
    lines.push(`### Spam patterns`);
    lines.push("");
    if (log.spam.length === 0) {
      lines.push("No configured spam patterns matched.");
    } else {
      lines.push("| Pattern | Count | First timestamp | Last timestamp | First line | Last line |");
      lines.push("|---|---:|---|---|---:|---:|");
      for (const s of log.spam) {
        lines.push(
          `| ${esc(s.id)} | ${s.count} | ${esc(s.first_timestamp ?? "n/a")} | ${esc(s.last_timestamp ?? "n/a")} | ${s.first_line} | ${s.last_line} |`,
        );
      }
    }
    lines.push("");
    lines.push(`### Lag markers`);
    lines.push("");
    lines.push(`- "Can't keep up!" occurrences: ${log.lag.count}`);
    if (log.lag.worst !== null) {
      lines.push(
        `- Worst: line ${log.lag.worst.line} (${log.lag.worst.timestamp ?? "no timestamp"}): ${log.lag.worst.ms_behind} ms / ${log.lag.worst.ticks_behind} ticks behind`,
      );
    }
    lines.push("");
    lines.push(`### Root cause`);
    lines.push("");
    const rc = log.root_cause;
    if (rc === null) {
      lines.push("No `MixinTransformerError` or `InjectionError` found in this log.");
    } else {
      lines.push(`- First root-cause exception: \`${rc.kind}\` at line ${rc.line} (${rc.timestamp ?? "no timestamp"})`);
      lines.push(`- Outer: \`${rc.outer_exception}\`: ${esc(rc.outer_message)}`);
      lines.push(`- Inner: \`${rc.inner_exception ?? "n/a"}\`: ${esc(rc.inner_message ?? "n/a")}`);
      lines.push(`- Trigger: mod \`${rc.trigger_mod_id ?? "n/a"}\`, class \`${rc.trigger_class ?? "n/a"}\``);
      if (rc.injection_failure !== null) {
        const f = rc.injection_failure;
        lines.push(
          `- Injection failure: ${f.injector_kind ?? "unknown kind"} method \`${f.handler}\` in \`${f.mixin_config}:${f.mixin_class}\` from mod \`${f.mod_id}\`; succeeded ${f.succeeded}/${f.required}; scanned ${f.targets_scanned} target(s)`,
        );
      } else {
        lines.push("- Injection failure: could not parse a `Critical injection failure` detail line.");
      }
      if (rc.preceding_conflict !== null) {
        const c = rc.preceding_conflict;
        lines.push(
          `- Preceding conflict (line ${c.line}, ${c.timestamp ?? "no timestamp"}): ${c.annotation} — skipped \`${c.skipped.mixin_config}:${c.skipped.mixin_class}\` from \`${c.skipped.mod_id}\` (priority ${c.skipped.priority}) because \`${c.winner.mixin_config}:${c.winner.mixin_class}\` from \`${c.winner.mod_id}\` (priority ${c.winner.priority}) already redirected it`,
        );
      } else {
        lines.push("- Preceding conflict: none found in the 80 lines before the root cause.");
      }
      lines.push(
        `- Downstream cascade: ${rc.downstream.no_class_def_found_lines} NoClassDefFoundError line(s); failed mod ids: ${rc.downstream.failed_mod_ids.length === 0 ? "none" : rc.downstream.failed_mod_ids.map((m) => `\`${m}\``).join(", ")}; mod construction errors: ${rc.downstream.mod_construction_errors === null ? "n/a" : String(rc.downstream.mod_construction_errors)}`,
      );
      if (rc.stack_frames.length > 0) {
        lines.push(`- Top stack frames:`);
        for (const frame of rc.stack_frames) lines.push(`  - \`${esc(frame)}\``);
      }
    }
    lines.push("");
    lines.push(`### Crash reports`);
    lines.push("");
    lines.push(`- Files in \`${log.crash_reports.directory}/\`: ${log.crash_reports.file_count}`);
    for (const reportInfo of log.crash_reports.recent) {
      lines.push(
        `  - \`${reportInfo.file}\` (${reportInfo.bytes} bytes): MixinTransformerError=${String(reportInfo.has_mixin_transformer_error)}, InjectionError=${String(reportInfo.has_injection_error)}, NoClassDefFoundError=${String(reportInfo.has_no_class_def_found)}`,
      );
    }
  }
  lines.push("");

  lines.push(`## 2. Mixin inspector (static JAR scan)`);
  lines.push("");
  lines.push(
    `- Mods: ${mixin.mods.enabled_jars} enabled jar(s), ${mixin.mods.disabled_jars} disabled jar(s), ${mixin.mods.jars_with_mixin_configs} jar(s) with mixin configs`,
  );
  const annotationCounts = Object.entries(mixin.parsed.handler_annotations)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  lines.push(
    `- Parsed: ${mixin.parsed.mixin_configs} mixin config(s), ${mixin.parsed.mixin_classes_inspected} mixin class(es), ${mixin.parsed.handlers_total} handler annotation(s) [${annotationCounts.length === 0 ? "none" : annotationCounts}], ${mixin.parsed.collision_keys_checked} collision key(s) checked`,
  );
  if (mixin.mods.disabled_jar_names.length > 0) {
    lines.push(`- Disabled jars: ${mixin.mods.disabled_jar_names.map((j) => `\`${j}\``).join(", ")}`);
  }
  lines.push("");
  lines.push(`### Active collisions: ${mixin.collisions.active_count}`);
  lines.push("");
  if (mixin.collisions.active.length === 0) {
    lines.push("No active collisions detected.");
  } else {
    for (const collision of mixin.collisions.active) lines.push(...renderCollision(collision), "");
  }
  lines.push(`### Disabled-jar potential collisions: ${mixin.collisions.disabled_potential_count}`);
  lines.push("");
  if (mixin.collisions.disabled_potential.length === 0) {
    lines.push("No collisions involving disabled jars.");
  } else {
    for (const collision of mixin.collisions.disabled_potential) lines.push(...renderCollision(collision), "");
  }
  if (mixin.errors.length > 0) {
    lines.push(`### Inspector errors: ${mixin.errors.length}`);
    for (const err of mixin.errors) lines.push(`- ${err}`);
    lines.push("");
  }

  lines.push(`## 3. Thread forensics`);
  lines.push("");
  for (const s of thread.sources) {
    lines.push(`- Source \`${s.file}\`: exists=${String(s.exists)}, ${s.bytes} bytes, ${s.lines} lines`);
  }
  lines.push(`- Primary source: \`${thread.primary_source}\``);
  lines.push("");
  lines.push(`### Decoupled hang`);
  lines.push("");
  lines.push(`- Detected: **${thread.decoupled_hang.detected ? "YES" : "NO"}**`);
  lines.push(`- Explanation: ${thread.decoupled_hang.explanation}`);
  lines.push(`- Last Render-thread logout marker: ${eventLine(thread.decoupled_hang.render_hang_marker)}`);
  lines.push(`- Last Server-thread stop: ${eventLine(thread.decoupled_hang.last_server_stop)}`);
  lines.push(
    `- After marker: server_stop=${String(thread.decoupled_hang.server_stop_after_marker)}, server_thread_events=${thread.decoupled_hang.server_thread_events_after_marker}, spark_timeouts=${thread.decoupled_hang.spark_timeouts_after_marker}`,
  );
  lines.push(`- Last Server-thread event: ${eventLine(thread.last_server_thread_event)}`);
  if (thread.last_server_thread_event !== null && thread.last_server_thread_event.mixin_apply !== null) {
    const m = thread.last_server_thread_event.mixin_apply;
    lines.push(`  - Mixin apply: \`${m.mixin}\` from \`${m.config}\` into \`${m.target}\``);
  }
  lines.push(`- Last Render-thread event: ${eventLine(thread.last_render_thread_event)}`);
  lines.push("");
  lines.push(`### Spark world-statistics timeouts: ${thread.spark_timeouts.count}`);
  for (const t of thread.spark_timeouts.events) {
    lines.push(
      `- \`${t.file}:${t.line}\` ${t.timestamp ?? "no timestamp"} [${t.thread}] (interval: ${t.interval_seconds === null ? "n/a" : `${t.interval_seconds}s`})`,
    );
  }
  lines.push("");
  lines.push(`### "Can't keep up!" markers: ${thread.cant_keep_up.count}`);
  if (thread.cant_keep_up.worst !== null) {
    const w = thread.cant_keep_up.worst;
    lines.push(`- Worst: \`${w.file}:${w.line}\` ${w.timestamp ?? "no timestamp"} — ${w.ms_behind} ms / ${w.ticks_behind} ticks behind`);
  }
  if (thread.live_dump !== null) {
    lines.push("");
    lines.push(`### Live thread dump`);
    lines.push(`- jps command: ${thread.live_dump.jps_command ?? "unavailable"}`);
    lines.push(`- Java candidates: ${thread.live_dump.candidates.length}`);
    for (const d of thread.live_dump.dumps) {
      lines.push(
        `  - pid ${d.pid} (${d.main_class}) -> \`${d.file}\`: Server thread state=${d.server_thread_state ?? "n/a"}, top=${d.server_thread_top_frame ?? "n/a"}; Render state=${d.render_thread_state ?? "n/a"}; deadlock=${String(d.deadlock_detected)}`,
      );
    }
    if (thread.live_dump.note !== null) lines.push(`- Note: ${thread.live_dump.note}`);
  }
  lines.push("");

  lines.push(`## 4. Spark / JVM auditor`);
  lines.push("");
  lines.push(`### JVM flags`);
  lines.push("");
  lines.push(`- Launches recorded: ${spark.jvm.launches_total}`);
  lines.push(
    `- Latest launch: ${spark.jvm.latest_launch === null ? "n/a" : `${spark.jvm.latest_launch.timestamp} args="${spark.jvm.latest_launch.jvm_args}"`}`,
  );
  lines.push(
    `- Last launch with explicit JVM args: ${spark.jvm.last_nonempty_args_launch === null ? "n/a" : `${spark.jvm.last_nonempty_args_launch.timestamp} args="${spark.jvm.last_nonempty_args_launch.jvm_args}"`}`,
  );
  if (spark.jvm.instance_override !== null) {
    const o = spark.jvm.instance_override;
    lines.push(
      `- Instance override: javaArgsOverride=${o.java_args_override === null ? "null" : JSON.stringify(o.java_args_override)}, isMemoryOverride=${String(o.is_memory_override)}, allocatedMemory=${String(o.allocated_memory_mb)} MB, memoryAllocatedType=${String(o.memory_allocated_type)}`,
    );
  }
  if (spark.jvm.effective !== null) {
    lines.push(`- Effective JVM args (${spark.jvm.effective.source}): "${spark.jvm.effective.jvm_args}"`);
  }
  lines.push("");
  for (const check of spark.jvm.checks) {
    lines.push(`- **[${check.status}] ${check.id}**: ${check.label} — ${check.detail}`);
  }
  lines.push("");
  lines.push(`### Profiler call-tree scan`);
  lines.push("");
  lines.push(`- Files scanned: ${spark.profiler.files_scanned}; nodes scanned: ${spark.profiler.nodes_scanned}`);
  if (spark.profiler.skipped_reason !== null) lines.push(`- ${spark.profiler.skipped_reason}`);
  for (const note of spark.profiler.notes) lines.push(`- Note: ${note}`);
  for (const f of spark.profiler.findings) {
    lines.push(`- \`${f.suspect_id}\`: ${f.label} — matches=${f.matches}, total_time=${f.total_time === null ? "n/a" : String(f.total_time)}`);
    for (const n of f.top_nodes) {
      lines.push(`  - \`${n.node}\` time=${n.time === null ? "n/a" : String(n.time)} at \`${n.path}\``);
    }
  }
  lines.push("");

  const forensics = report.forensics;
  lines.push(`## 5. Gameplay & death forensics`);
  lines.push("");
  lines.push(`### KubeJS \`[FORENSICS]\` telemetry`);
  lines.push("");
  for (const s of forensics.telemetry.sources) {
    lines.push(`- Source \`${s.file}\`: exists=${String(s.exists)}, ${s.bytes} bytes, ${s.lines} lines`);
  }
  lines.push(
    `- Lines with \`[FORENSICS]\` prefix: ${forensics.telemetry.lines_with_prefix}; parsed records: ${forensics.telemetry.parsed_records}; malformed lines: ${forensics.telemetry.malformed_lines}`,
  );
  const hurt = forensics.telemetry.hurt;
  lines.push(
    `- HURT events: ${hurt.total}; total damage: ${hurt.total_damage}; distance min/max/avg: ${hurt.distance.min === null ? "n/a" : String(hurt.distance.min)} / ${hurt.distance.max === null ? "n/a" : String(hurt.distance.max)} / ${hurt.distance.avg === null ? "n/a" : String(hurt.distance.avg)}`,
  );
  const hurtVictims = Object.entries(hurt.by_victim_type).map(([k, v]) => `${k}=${v}`).join(", ");
  const hurtAttackers = Object.entries(hurt.by_attacker_type).map(([k, v]) => `${k}=${v}`).join(", ");
  lines.push(`  - by victim type: ${hurtVictims.length === 0 ? "none" : hurtVictims}`);
  lines.push(`  - by attacker type: ${hurtAttackers.length === 0 ? "none" : hurtAttackers}`);
  for (const e of hurt.player_events) {
    lines.push(
      `  - player HURT ${e.timestamp ?? "no timestamp"}: attacker=${e.attacker_type ?? "n/a"} at ${e.attacker_pos === null ? "n/a" : `[${e.attacker_pos.join(", ")}]`} dist=${e.distance === null ? "n/a" : String(e.distance)} dmg=${e.damage_amount === null ? "n/a" : String(e.damage_amount)} health_after=${e.health_after === null ? "n/a" : String(e.health_after)} mainhand=${e.mainhand ?? "n/a"} offhand=${e.offhand ?? "n/a"}`,
    );
  }
  lines.push(`- DEATH events: ${forensics.telemetry.deaths.length}`);
  for (const d of forensics.telemetry.deaths) {
    lines.push(
      `  - ${d.timestamp ?? "no timestamp"}: ${d.victim_type} (${d.victim_name}) at ${d.victim_pos === null ? "n/a" : `[${d.victim_pos.join(", ")}]`} damage=${d.damage_type ?? "n/a"} attacker=${d.attacker_type ?? "n/a"} attacker_pos=${d.attacker_pos === null ? "n/a" : `[${d.attacker_pos.join(", ")}]`} dist=${d.distance === null ? "n/a" : String(d.distance)}`,
    );
  }
  const threatByType = Object.entries(forensics.telemetry.threat_spawns.by_entity_type)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  lines.push(
    `- THREAT_SPAWN events: ${forensics.telemetry.threat_spawns.total}; by entity type: ${threatByType.length === 0 ? "none" : threatByType}; closest player distance: ${forensics.telemetry.threat_spawns.closest_player_dist === null ? "n/a" : String(forensics.telemetry.threat_spawns.closest_player_dist)}`,
  );
  lines.push("");
  lines.push(`### Save telemetry (stats + death backups)`);
  lines.push("");
  if (forensics.saves.length === 0) {
    lines.push("No saves found.");
  } else {
    for (const s of forensics.saves) {
      const killed = Object.entries(s.killed_by).map(([k, v]) => `${k}=${v}`).join(", ");
      const used = s.top_used.map((u) => `${u.id} x${u.count}`).join(", ");
      lines.push(
        `- \`${s.save}\`: deaths=${s.deaths === null ? "n/a" : String(s.deaths)}, damage_taken=${s.damage_taken === null ? "n/a" : String(s.damage_taken)}, damage_blocked_by_shield=${s.damage_blocked_by_shield === null ? "none" : String(s.damage_blocked_by_shield)}; killed_by: ${killed.length === 0 ? "none" : killed}; top_used: ${used.length === 0 ? "none" : used}; deathbackup files=${s.deathbackup_file_count}${s.latest_backup === null ? "" : ` (latest ${s.latest_backup.file}, ${s.latest_backup.bytes} bytes)`}`,
      );
    }
  }
  lines.push("");
  lines.push(`### Registry dump & starter kits`);
  lines.push("");
  const rd = forensics.registry_dump;
  lines.push(
    `- \`${rd.dump_dir}/\`: exists=${String(rd.exists)}; entries: ${rd.root_entries.length === 0 ? "none" : rd.root_entries.map((e) => `\`${e}\``).join(", ")}; item registry: ${rd.item_registry_source === null ? "n/a" : `\`${rd.item_registry_source}\` (${rd.item_registry_entries ?? 0} entries)`}; registries written: ${rd.registries_written === null ? "n/a" : String(rd.registries_written)}`,
  );
  const kits = forensics.starter_kits;
  if (!kits.exists) {
    lines.push(`- Starter kits directory \`${kits.kits_directory}\` not found.`);
  } else if (kits.kit_files.length === 0) {
    lines.push(`- No active kit files in \`${kits.kits_directory}\`.`);
  } else {
    for (const k of kits.kit_files) {
      const unresolved = k.unresolved_ids.map((u) => `${u.slot}:${u.id}`).join(", ");
      lines.push(
        `- Kit \`${k.file}\`: lines=${k.lines}, items=${k.items}, duplicate keys=${k.duplicate_keys.length === 0 ? "none" : k.duplicate_keys.join(", ")}, unbalanced lines=${k.unbalanced_lines.length === 0 ? "none" : k.unbalanced_lines.join(", ")}, unresolved ids=${unresolved.length === 0 ? "none" : unresolved}`,
      );
    }
  }
  for (const note of forensics.notes) lines.push(`- Note: ${note}`);
  lines.push("");

  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}
