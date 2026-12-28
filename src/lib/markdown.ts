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
    if (f.remediation !== undefined) lines.push(`  - pattern: ${f.remediation}`);
    for (const n of f.top_nodes) {
      lines.push(`  - \`${n.node}\` time=${n.time === null ? "n/a" : String(n.time)} at \`${n.path}\``);
    }
  }
  lines.push("");
  const sps = spark.spark_profile_summary;
  lines.push(`### Native spark profile (protobuf \`.sparkprofile\`)`);
  lines.push("");
  if (sps.skipped_reason !== null) lines.push(`- ${sps.skipped_reason}`);
  for (const note of sps.notes) lines.push(`- Note: ${note}`);
  for (const file of sps.files) {
    lines.push(`- \`${file.file}\`: ${fmtBytes(file.bytes)}; sha256 \`${file.sha256}\``);
    lines.push(
      `  - metadata: start_time=${file.start_time_ms === null ? "n/a" : String(file.start_time_ms)}, end_time=${file.end_time_ms === null ? "n/a" : String(file.end_time_ms)}, interval=${file.interval_ms === null ? "n/a" : String(file.interval_ms)} ms, number_of_ticks=${file.number_of_ticks === null ? "n/a" : String(file.number_of_ticks)}, time_windows=${file.time_windows.length === 0 ? "none" : String(file.time_windows.length)}, threads=${file.threads_total}, invalid_refs=${file.invalid_refs}`,
    );
  }
  if (sps.files.length > 0) {
    const sm = sps.metrics.server;
    const rm = sps.metrics.render;
    const fmtMs = (v: number | null): string => (v === null ? "n/a" : `${String(v)} ms`);
    const fmtPct = (v: number | null): string => (v === null ? "n/a" : `${String(v)}%`);
    lines.push("");
    lines.push(`| Server thread metric | Value |`);
    lines.push(`| --- | --- |`);
    lines.push(`| Thread total | ${fmtMs(sm.thread_total_ms)} |`);
    lines.push(
      `| tickServer | ${fmtMs(sm.tick_server_ms)} (${sm.tick_server_ms_per_tick === null ? "n/a" : `${String(sm.tick_server_ms_per_tick)} ms/tick`}) |`,
    );
    lines.push(
      `| EntityTickList#forEach | ${fmtMs(sm.entity_tick_ms)} (${fmtPct(sm.entity_tick_share_of_tick_server_pct)} of tickServer) |`,
    );
    lines.push(
      `| Spore subtree self | ${fmtMs(sm.spore_subtree_self_ms)} (${fmtPct(sm.spore_subtree_self_share_of_tick_server_pct)} of tickServer); ${fmtMs(sm.spore_under_entity_tick_self_ms)} under entity tick |`,
    );
    lines.push(
      `| Spore pathfinding self (net.minecraft.world.level.pathfinder) | ${fmtMs(sm.spore_pathfinding_self_ms)} (${fmtPct(sm.spore_pathfinding_share_of_entity_tick_pct)} of entity tick; ${fmtPct(sm.spore_pathfinding_share_of_spore_self_pct)} of spore self) |`,
    );
    lines.push(
      `| Immersive Seasons onWorldTick | ${fmtMs(sm.immersive_seasons_on_world_tick_ms)} (${fmtPct(sm.immersive_seasons_share_of_tick_server_pct)} of tickServer); getChunkBlocking ${fmtMs(sm.immersive_seasons_chunk_blocking_ms)}; park ${fmtMs(sm.immersive_seasons_park_ms)} |`,
    );
    lines.push(
      `| Flowing Fluids (FlowingFluid#tick) | ${fmtMs(sm.flowing_fluids_fluid_tick_ms)} total in thread (${fmtPct(sm.flowing_fluids_fluid_tick_share_of_thread_pct)} of thread); ${fmtMs(sm.flowing_fluids_in_tick_server_ms)} inside tickServer (${fmtPct(sm.flowing_fluids_in_tick_server_share_pct)} of tickServer); ${fmtMs(sm.flowing_fluids_postgen_tick_ms)} chunk post-generation (waitUntilNextTick); addSurroundingPositions self ${fmtMs(sm.flowing_fluids_connected_search_self_ms)} |`,
    );
    lines.push("");
    lines.push(`| Render thread metric | Value |`);
    lines.push(`| --- | --- |`);
    lines.push(`| Thread total | ${fmtMs(rm.thread_total_ms)} |`);
    lines.push(`| GPU sync wait (GL32C#nglClientWaitSync) | ${fmtMs(rm.gpu_sync_wait_ms)} (${fmtPct(rm.gpu_sync_wait_share_pct)}) |`);
    lines.push(`| NormalHelper#computeFaceNormal | ${fmtMs(rm.compute_face_normal_ms)} |`);
    lines.push(`| BufferBuilder#addVertex | ${fmtMs(rm.buffer_add_vertex_ms)} |`);
    lines.push(`| Entity shader self (NormalHelper + addVertex) | ${fmtMs(rm.entity_shader_self_ms)} (${fmtPct(rm.entity_shader_share_pct)}) |`);
    lines.push(`| Spore subtree self | ${fmtMs(rm.spore_subtree_self_ms)} (${fmtPct(rm.spore_subtree_share_pct)}) |`);
    lines.push("");
    lines.push(`#### Server subsystems under entity tick (self-time)`);
    lines.push("");
    for (const s of sm.subsystems_under_entity_tick) {
      lines.push(`- \`${s.name}\`: ${fmtMs(s.self_ms)} (${fmtPct(s.share_of_entity_tick_pct)} of entity tick)`);
    }
    lines.push("");
    lines.push(`#### Render spore renderers (inclusive time)`);
    lines.push("");
    for (const r of rm.spore_renderers) {
      lines.push(`- \`${r.label}\`: inclusive ${String(r.inclusive_ms)} ms, self ${String(r.self_ms)} ms`);
    }
    lines.push("");
    if (sps.suspect_findings.length > 0) {
      lines.push(`#### Profile pattern observations (rules/known_patterns.json profiler.suspects)`);
      lines.push("");
      for (const f of sps.suspect_findings) {
        lines.push(`- \`${f.suspect_id}\`: ${f.label} — matches=${f.matches}, total=${String(f.total_ms)} ms; top: ${f.top_nodes.map((n) => `\`${n.node}\` ${n.ms} ms`).join(", ")}`);
        if (f.remediation !== undefined) lines.push(`  - pattern: ${f.remediation}`);
      }
      lines.push("");
    }
    lines.push(`#### Top self-time nodes`);
    lines.push("");
    for (const file of sps.files) {
      if (file.server !== null) {
        lines.push(`- Server thread (total ${String(file.server.total_ms)} ms, ${file.server.nodes} nodes):`);
        for (const e of file.server.top_self.slice(0, 10)) {
          lines.push(`  - \`${e.label}\`: self ${String(e.self_ms)} ms, inclusive ${String(e.inclusive_ms)} ms`);
        }
      }
      if (file.render !== null) {
        lines.push(`- Render thread (total ${String(file.render.total_ms)} ms, ${file.render.nodes} nodes):`);
        for (const e of file.render.top_self.slice(0, 10)) {
          lines.push(`  - \`${e.label}\`: self ${String(e.self_ms)} ms, inclusive ${String(e.inclusive_ms)} ms`);
        }
      }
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


  const shader = report.shader_pipeline;
  lines.push(`## 6. Shader & render pipeline`);
  lines.push("");
  lines.push(`### Iris configuration (\`${shader.iris.path}\`)`);
  lines.push("");
  if (!shader.iris.exists) {
    lines.push("- File not found.");
  } else {
    lines.push(
      `- enableShaders=${shader.iris.enable_shaders === null ? "n/a" : String(shader.iris.enable_shaders)}; shaderPack=${shader.iris.shader_pack ?? "n/a"} (present in shaderpacks/: ${shader.iris.configured_pack_present === null ? "n/a" : String(shader.iris.configured_pack_present)}); maxShadowRenderDistance=${shader.iris.max_shadow_render_distance === null ? "n/a" : String(shader.iris.max_shadow_render_distance)}`,
    );
    lines.push(`- mtime (UTC): ${shader.iris.mtime_utc ?? "n/a"}`);
    const props = Object.entries(shader.iris.properties)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    lines.push(`- Properties: ${props.length === 0 ? "none" : props}`);
  }
  lines.push("");
  lines.push(`### Shaderpacks (\`${shader.shaderpacks.directory}/\`)`);
  lines.push("");
  if (!shader.shaderpacks.exists) {
    lines.push("- Directory not found.");
  } else {
    if (shader.shaderpacks.entries.length === 0) {
      lines.push("- No entries.");
    } else {
      for (const entry of shader.shaderpacks.entries) {
        lines.push(`- \`${entry.name}\`: ${entry.bytes} bytes (${entry.kind})`);
      }
    }
    for (const err of shader.shaderpacks.errors) lines.push(`- directory error: ${esc(err)}`);
    lines.push("");
    if (shader.shaderpacks.packs.length === 0) {
      lines.push("- No shaderpack archives or directories to parse.");
      lines.push("");
    }
    for (const pack of shader.shaderpacks.packs) {
      lines.push(`- **\`${pack.name}\`** (${pack.kind}, ${pack.bytes} bytes)`);
      if (pack.sidecar_options !== null) {
        const sidecar = Object.entries(pack.sidecar_options)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ");
        lines.push(`  - sidecar options (\`${pack.name}.txt\`): ${sidecar.length === 0 ? "empty" : sidecar}`);
      } else {
        lines.push("  - sidecar options: none");
      }
      lines.push(
        `  - shaders root: ${pack.shaders_root === null ? "n/a" : `\`${pack.shaders_root}\``}; shaders.properties: ${pack.shaders_properties === null ? "n/a" : `\`${pack.shaders_properties}\``}`,
      );
      const profileNames = Object.keys(pack.profiles);
      lines.push(`  - profiles (${profileNames.length}): ${profileNames.length === 0 ? "none" : profileNames.join(", ")}`);
      const shadowEntries = Object.entries(pack.shadow_keys).map(([k, v]) => `${k}=${v}`);
      lines.push(`  - shadow keys (${shadowEntries.length}): ${shadowEntries.length === 0 ? "none" : shadowEntries.join("; ")}`);
      if (pack.settings_files.length === 0) {
        lines.push("  - define files: none");
      } else {
        for (const file of pack.settings_files) {
          const defineText = file.defines
            .map((d) => {
              if (d.distinct_values.length > 1) return `${d.name}=[${d.distinct_values.join("|")}]`;
              return d.value === null ? d.name : `${d.name}=${d.value}`;
            })
            .join(", ");
          lines.push(
            `  - defines from \`${file.entry}\` (${file.defines.length}): ${defineText.length === 0 ? "none" : defineText}`,
          );
        }
      }
      for (const err of pack.errors) lines.push(`  - error: ${err}`);
    }
  }
  lines.push("");
  lines.push(`### Render options (\`${shader.options.path}\`)`);
  lines.push("");
  if (!shader.options.exists) {
    lines.push("- File not found.");
  } else {
    const optEntries = Object.entries(shader.options.values).map(([k, v]) => `${k}=${v}`);
    lines.push(`- ${optEntries.length === 0 ? "none of the requested keys found" : optEntries.join(", ")}`);
    if (shader.iris.max_shadow_render_distance !== null) {
      const renderDistance = shader.options.values["renderDistance"];
      lines.push(
        `- maxShadowRenderDistance=${shader.iris.max_shadow_render_distance} (iris.properties) vs renderDistance=${renderDistance ?? "n/a"} (options.txt)`,
      );
    }
  }
  lines.push("");
  lines.push(`### GL error analysis (\`${shader.gl_errors.source}\`)`);
  lines.push("");
  if (!shader.gl_errors.exists) {
    lines.push("- Source not found.");
  } else {
    lines.push(`- GL_INVALID_OPERATION lines: ${shader.gl_errors.total}`);
    const byId = Object.entries(shader.gl_errors.by_id)
      .map(([k, v]) => `id=${k}: ${v}`)
      .join(", ");
    lines.push(`- By debug-message id: ${byId.length === 0 ? "none" : byId}`);
    for (const [message, count] of Object.entries(shader.gl_errors.by_message)) {
      lines.push(`  - \`${esc(message)}\`: ${count}`);
    }
    lines.push(
      `- First: ${shader.gl_errors.first_timestamp ?? "n/a"}; last: ${shader.gl_errors.last_timestamp ?? "n/a"}; span: ${shader.gl_errors.span_seconds === null ? "n/a" : `${shader.gl_errors.span_seconds}s`}`,
    );
    lines.push(
      `- Per second: peak ${shader.gl_errors.peak_per_second}; mean over seconds with errors ${shader.gl_errors.mean_per_second_active === null ? "n/a" : String(shader.gl_errors.mean_per_second_active)}; seconds with errors ${shader.gl_errors.seconds_with_errors}`,
    );
    const state = shader.gl_errors.errors_by_shader_state;
    lines.push(`- Errors by shader state: disabled=${state.disabled}, enabled=${state.enabled}, unknown=${state.unknown}`);
    lines.push(`- Any errors with shaders disabled: **${shader.any_errors_with_shaders_disabled ? "YES" : "NO"}**`);
    lines.push("");
    lines.push("| # | State | Pack | Start | End | Duration (s) | GL errors | Errors/s |");
    lines.push("|---:|---|---|---|---|---:|---:|---:|");
    for (const segment of shader.segments) {
      lines.push(
        `| ${segment.index} | ${segment.state} | ${esc(segment.pack ?? "-")} | ${esc(segment.start_timestamp ?? "n/a")} | ${esc(segment.end_timestamp ?? "n/a")} | ${segment.duration_seconds === null ? "n/a" : String(segment.duration_seconds)} | ${segment.gl_errors} | ${segment.rate_per_second === null ? "n/a" : String(segment.rate_per_second)} |`,
      );
    }
    lines.push("");
  }
  const ctx = shader.first_error_context;
  if (ctx === null) {
    lines.push("- First GL error context: not available.");
  } else {
    lines.push(
      `- First GL error in \`${ctx.source}\` at line ${ctx.line} (${ctx.timestamp ?? "no timestamp"}); ${ctx.preceding_lines.length} preceding line(s):`,
    );
    lines.push("");
    lines.push("```text");
    for (const l of ctx.preceding_lines) lines.push(l);
    lines.push("```");
  }
  lines.push("");
  lines.push(`### Non-quad face model warnings`);
  lines.push("");
  const nq = shader.non_quad_face;
  if (nq.total === 0) {
    lines.push("- No `Non-quad face` lines in the log.");
  } else {
    lines.push(
      `- Total: ${nq.total}; first: ${nq.first_timestamp ?? "n/a"} (line ${nq.first_line ?? "n/a"}); peak per second: ${nq.peak_per_second}`,
    );
    if (nq.first_spike === null) {
      lines.push(`- No spike >= ${nq.spike_threshold_per_second}/s.`);
    } else {
      lines.push(
        `- First spike (>= ${nq.spike_threshold_per_second}/s): ${nq.first_spike.second ?? "n/a"} with ${nq.first_spike.count} line(s); first line ${nq.first_spike.first_line}; ${nq.first_spike.preceding_lines.length} preceding line(s):`,
      );
      lines.push("");
      lines.push("```text");
      for (const l of nq.first_spike.preceding_lines) lines.push(l);
      lines.push("```");
    }
  }
  lines.push("");
  lines.push(`### Mod render-hook inventory (static class-file byte scan)`);
  lines.push("");
  const hooks = shader.render_hooks;
  lines.push(
    `- mods/ exists: ${String(hooks.mods_dir_exists)}; jars scanned: ${hooks.jars_scanned}; jars with any hit: ${hooks.jars_with_hits}; nested jar-in-jar archives scanned: ${hooks.nested_jars_scanned} (with hits: ${hooks.nested_jars.length}); tokens: ${hooks.tokens.map((t) => `\`${t}\``).join(", ")}`,
  );
  if (hooks.jars.length === 0) {
    lines.push("- No jar class files contain any scanned token.");
  } else {
    for (const jar of hooks.jars) {
      const hits = Object.entries(jar.hits)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      lines.push(
        `- \`${jar.jar}\`${jar.disabled ? " (disabled)" : ""}: classes scanned=${jar.classes_scanned}; hits: ${hits}${jar.blit_classes.length === 0 ? "" : `; blit classes: ${jar.blit_classes.map((c) => `\`${c}\``).join(", ")}`}`,
      );
    }
  }
  for (const nested of hooks.nested_jars) {
    const hits = Object.entries(nested.hits)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    lines.push(
      `- nested \`${nested.jar}\`: classes scanned=${nested.classes_scanned}; hits: ${hits}${nested.blit_classes.length === 0 ? "" : `; blit classes: ${nested.blit_classes.map((c) => `\`${c}\``).join(", ")}`}`,
    );
  }
  if (hooks.nested_jars_skipped.length > 0) {
    lines.push(`- nested jar-in-jar archives skipped (over scan limit): ${hooks.nested_jars_skipped.length}`);
    for (const skipped of hooks.nested_jars_skipped) {
      lines.push(`  - \`${skipped.jar}\` (${skipped.bytes} bytes)`);
    }
  }
  lines.push("");
  lines.push(`#### Blit call sites (javap -p -c)`);
  lines.push("");
  if (hooks.gl_blit_calls.length === 0) {
    lines.push("No blit call sites found in the disassembled classes.");
  } else {
    for (const call of hooks.gl_blit_calls) {
      lines.push(
        `- \`${call.jar}\` \`${call.class}#${call.method}\` @${call.bytecode_offset} [${call.kind}]: \`${call.call}\` — mask=${call.mask_constant === null ? "n/a" : `${call.mask_name ?? "?"} (${call.mask_constant})`}; filter=${call.filter_constant === null ? "n/a" : `${call.filter_name ?? "?"} (${call.filter_constant})`}; depth bit=${String(call.uses_depth_bit)}`,
      );
      if (call.kind === "copy_depth_from") {
        lines.push("  - mask/filter are implied by vanilla RenderTarget.copyDepthFrom (GL_DEPTH_BUFFER_BIT, GL_NEAREST); not inferred from this class's bytecode");
      }
      if (call.preceding_instructions.length > 0) {
        lines.push(`  - preceding instructions: ${call.preceding_instructions.map((i) => `\`${esc(i)}\``).join(" | ")}`);
      }
    }
  }
  lines.push("");
  lines.push(`- Depth-mask candidates (mask includes GL_DEPTH_BUFFER_BIT): ${hooks.depth_blit_candidates.length}`);
  for (const call of hooks.depth_blit_candidates) {
    lines.push(
      `  - \`${call.jar}\` \`${call.class}#${call.method}\` @${call.bytecode_offset} [${call.kind}] mask=${call.mask_name ?? "?"} (${call.mask_constant ?? "?"})`,
    );
  }
  lines.push(`- Composition-pattern bytecode observations (leads, not measurements): ${hooks.bytecode_observations.length}`);
  for (const obs of hooks.bytecode_observations) {
    lines.push(`  - [${obs.id}] \`${obs.jar}\` \`${obs.class}\` — ${obs.label}`);
    lines.push(`    - evidence: ${obs.evidence}`);
    lines.push(`    - pattern: ${obs.remediation}`);
  }
  for (const err of hooks.javap_errors) lines.push(`- javap error: ${err}`);
  for (const err of hooks.scan_errors) lines.push(`- scan error: ${err}`);
  lines.push("");
  lines.push(`### TurboFPS (\`${shader.turbofps.path}\`)`);
  lines.push("");
  if (!shader.turbofps.exists) {
    lines.push("- File not found.");
  } else if (shader.turbofps.parse_error !== null) {
    lines.push(`- Parse error: ${shader.turbofps.parse_error}`);
  } else {
    const fields = Object.entries(shader.turbofps.fields)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(", ");
    lines.push(`- Fields: ${fields.length === 0 ? "none" : fields}`);
    const flags = Object.entries(shader.turbofps.flags)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(", ");
    lines.push(`- Flags: ${flags.length === 0 ? "none" : flags}`);
  }
  lines.push("");
  lines.push(`### Shader pipeline notes`);
  lines.push("");
  if (shader.notes.length === 0) lines.push("- None.");
  for (const note of shader.notes) lines.push(`- ${note}`);
  lines.push("");

  const glTrace = report.gl_trace;
  lines.push(`## 7. GL trace (gl-forensics companion mod)`);
  lines.push("");
  for (const s of glTrace.sources) {
    lines.push(`- Source \`${s.file}\`: exists=${String(s.exists)}, ${s.bytes} bytes, ${s.lines} lines`);
  }
  lines.push(
    `- Lines with \`[GL_FORENSICS]\` prefix: ${glTrace.lines_with_prefix}; parsed GL_ERROR_TRACE records: ${glTrace.parsed_records}; malformed: ${glTrace.malformed_lines}; other events: ${glTrace.non_error_records}`,
  );
  const callerSummary = Object.entries(glTrace.by_caller_mod)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  const mutatorSummary = Object.entries(glTrace.by_mutator_mod)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  lines.push(`- By caller mod: ${callerSummary.length === 0 ? "none" : callerSummary}`);
  lines.push(`- By mutator mod (recent_fbo_mutations caller_mod): ${mutatorSummary.length === 0 ? "none" : mutatorSummary}`);
  lines.push("");
  if (glTrace.traces.length === 0) {
    lines.push("No GL error traces recorded.");
  } else {
    for (const trace of glTrace.traces) {
      lines.push(
        `- **id=${trace.id ?? "n/a"} \`${esc(trace.message)}\`** — occurrences: ${trace.occurrences}; caller: ${trace.caller_mod ?? "unknown"}; frame: \`${trace.caller_class ?? "?"}#${trace.caller_method ?? "?"}(${trace.caller_line ?? "?"})\`; first ${trace.first_timestamp ?? "n/a"}; last ${trace.last_timestamp ?? "n/a"}`,
      );
      lines.push(`  - mutator mods: ${trace.mutator_mods.length === 0 ? "none" : trace.mutator_mods.join(", ")}`);
      if (trace.stack.length > 0) {
        lines.push(`  - stack (${trace.stack.length}):`);
        for (const frame of trace.stack) lines.push(`    - \`${esc(frame)}\``);
      }
      if (trace.recent_fbo_mutations.length > 0) {
        lines.push(`  - recent FBO mutations (${trace.recent_fbo_mutations.length}):`);
        for (const m of trace.recent_fbo_mutations) {
          const src =
            m.source_fbo_id === null
              ? ""
              : `; source fbo=${m.source_fbo_id} stencil=${String(m.source_stencil_enabled)} depth_format=${m.source_depth_format ?? "?"}`;
          lines.push(
            `    - seq=${m.seq ?? "?"} ${m.event ?? "?"} fbo=${m.fbo_id ?? "?"} ${m.width ?? "?"}x${m.height ?? "?"} stencil=${String(m.stencil_enabled)} depth_format=${m.depth_format ?? "?"}${src}; caller=${m.caller_mod ?? "unknown"} ${m.caller_class ?? "?"}#${m.caller_method ?? "?"}(${m.caller_line ?? "?"})`,
          );
        }
      }
    }
  }
  if (glTrace.notes.length > 0) {
    lines.push(`- Notes:`);
    for (const note of glTrace.notes) lines.push(`  - ${note}`);
  }
  lines.push("");

  const wl = report.world_legitimacy;
  lines.push(`## 8. World legitimacy & survival record`);
  lines.push("");
  for (const note of wl.notes) lines.push(`- Note: ${note}`);
  if (wl.saves.length === 0) lines.push("- No saves directory / no worlds found.");
  for (const save of wl.saves) {
    lines.push(`### ${save.save} — verdict: **${save.verdict}**`);
    lines.push("");
    lines.push(
      `- level.dat: name=${save.level_name ?? "n/a"}, hardcore=${String(save.hardcore)}, allowCommands=${String(save.allow_commands)}, GameType=${String(save.game_type)}, Difficulty=${String(save.difficulty)}, DifficultyLocked=${String(save.difficulty_locked)}, DayTime=${String(save.day_time)}, Time=${String(save.time)}, changed_since_old=${String(save.level_changed_since_old)}`,
    );
    if (save.player !== null) {
      const p = save.player;
      lines.push(
        `- player: playerGameType=${String(p.game_type)}, health=${String(p.health)}, food=${String(p.food)}, xpLevel=${String(p.xp_level)}, xpTotal=${String(p.xp_total)}, pos=[${p.pos.join(", ")}], instabuild=${String(p.instabuild)}, mayfly=${String(p.mayfly)}, invulnerable=${String(p.invulnerable)}`,
      );
    }
    if (save.stats !== null) {
      const s = save.stats;
      lines.push(
        `- stats: play_h=${s.play_time_ticks === null ? "n/a" : (s.play_time_ticks / 72000).toFixed(2)}, time_since_death_h=${s.time_since_death_ticks === null ? "n/a" : (s.time_since_death_ticks / 72000).toFixed(2)}, deaths=${String(s.deaths ?? 0)}, damage_taken=${String(s.damage_taken)}, mob_kills=${String(s.mob_kills)}, killed_by=${s.killed_by.length === 0 ? "none" : s.killed_by.join(", ")}`,
      );
    }
    lines.push(`- real advancements: ${save.real_advancements}; nether/end: ${save.nether_end_advancements.length === 0 ? "none" : save.nether_end_advancements.join(", ")}`);
    if (save.gamerule_anomalies.length > 0) lines.push(`- gamerule anomalies: ${save.gamerule_anomalies.join("; ")}`);
    if (save.tamper_indicators.length > 0) {
      lines.push(`- tamper indicators:`);
      for (const t of save.tamper_indicators) lines.push(`  - ${t}`);
    }
    lines.push("");
  }
  const ls = wl.log_signals;
  lines.push(`### Log signals (all saves)`);
  lines.push("");
  lines.push(`- LAN sessions: ${ls.lan_sessions.length}`);
  for (const x of ls.lan_sessions) lines.push(`  - ${x.file} ${x.timestamp} [${x.world ?? "?"}] ${x.detail}`);
  lines.push(`- player commands: ${ls.player_commands.length}`);
  for (const x of ls.player_commands) lines.push(`  - ${x.file} ${x.timestamp} [${x.world ?? "?"}] ${esc(x.detail)}`);
  lines.push(`- game mode changes: ${ls.game_mode_changes.length}`);
  for (const x of ls.game_mode_changes) lines.push(`  - ${x.file} ${x.timestamp} [${x.world ?? "?"}] ${esc(x.detail)}`);
  lines.push(`- time changes: ${ls.time_changes.length}`);
  for (const x of ls.time_changes) lines.push(`  - ${x.file} ${x.timestamp} [${x.world ?? "?"}] ${esc(x.detail)}`);
  lines.push(`- command errors: ${ls.command_errors.length}`);
  for (const x of ls.command_errors) lines.push(`  - ${x.file} ${x.timestamp} [${x.world ?? "?"}] ${esc(x.detail)}`);
  lines.push("");

  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}
