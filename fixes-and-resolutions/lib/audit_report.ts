import { readTextFileOrNull, stripBom } from "../../src/lib/util.ts";

/**
 * Read-only view of the fields fixes-and-resolutions needs from audit-report.json.
 * The report is the single input that authorizes a fix ("reads findings; refuses to
 * apply a fix if its precondition is not verified in the report").
 */
export interface FixAuditReport {
  schema_version: string;
  instance_path: string;
  iris: {
    enable_shaders: boolean | null;
    shader_pack: string | null;
    max_shadow_render_distance: number | null;
  };
  shaderpacks: Array<{
    name: string;
    sidecar_options: Record<string, string> | null;
    defines: Array<{ name: string; value: string | null; distinct_values: string[] }>;
  }>;
  gl_errors: {
    total: number;
    by_message: Record<string, number>;
  };
  depth_blit_candidates: Array<{ jar: string; class: string; method: string; kind: string }>;
  render_forensics_records: number;
  options_render_distance: number | null;
  spark_profile: {
    files: number;
    server: {
      thread_total_ms: number | null;
      tick_server_ms: number | null;
      tick_server_ms_per_tick: number | null;
      entity_tick_ms: number | null;
      entity_tick_share_of_tick_server_pct: number | null;
      spore_subtree_self_ms: number | null;
      spore_pathfinding_self_ms: number | null;
      spore_pathfinding_share_of_entity_tick_pct: number | null;
      immersive_seasons_on_world_tick_ms: number | null;
      immersive_seasons_share_of_tick_server_pct: number | null;
      immersive_seasons_chunk_blocking_ms: number | null;
      immersive_seasons_park_ms: number | null;
      flowing_fluids_fluid_tick_ms: number | null;
      flowing_fluids_fluid_tick_share_of_thread_pct: number | null;
      flowing_fluids_in_tick_server_ms: number | null;
      flowing_fluids_in_tick_server_share_pct: number | null;
      flowing_fluids_postgen_tick_ms: number | null;
      flowing_fluids_connected_search_self_ms: number | null;
    };
    render: {
      thread_total_ms: number | null;
      gpu_sync_wait_ms: number | null;
      compute_face_normal_ms: number | null;
      buffer_add_vertex_ms: number | null;
      entity_shader_self_ms: number | null;
      entity_shader_share_pct: number | null;
    };
  };
  turbofps: {
    exists: boolean;
    shadow_entity_distance: number | null;
    shadow_block_entity_distance: number | null;
  };
}

function rec(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function loadFixAuditReport(reportPath: string): FixAuditReport {
  const text = readTextFileOrNull(reportPath);
  if (text === null) {
    throw new Error(`audit report not found: ${reportPath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`audit report is not valid JSON: ${message}`);
  }
  const root = rec(parsed);
  const schema = str(root.schema_version);
  if (schema === null) throw new Error("audit report has no schema_version");
  const instance = rec(root.instance);
  const instancePath = str(instance.path);
  if (instancePath === null || instancePath.length === 0) {
    throw new Error("audit report has no instance.path");
  }
  const sp = rec(root.shader_pipeline);
  const irisRaw = rec(sp.iris);
  const iris = {
    enable_shaders: bool(irisRaw.enable_shaders),
    shader_pack: str(irisRaw.shader_pack),
    max_shadow_render_distance: num(irisRaw.max_shadow_render_distance),
  };
  const packs: FixAuditReport["shaderpacks"] = [];
  for (const packRaw of arr(rec(sp.shaderpacks).packs)) {
    const pack = rec(packRaw);
    const name = str(pack.name);
    if (name === null) continue;
    const sidecarRaw = pack.sidecar_options;
    let sidecar: Record<string, string> | null = null;
    if (typeof sidecarRaw === "object" && sidecarRaw !== null && !Array.isArray(sidecarRaw)) {
      sidecar = {};
      for (const key of Object.keys(sidecarRaw as Record<string, unknown>).sort()) {
        const value = str((sidecarRaw as Record<string, unknown>)[key]);
        if (value !== null) sidecar[key] = value;
      }
    }
    const defines: FixAuditReport["shaderpacks"][number]["defines"] = [];
    for (const fileRaw of arr(pack.settings_files)) {
      for (const defRaw of arr(rec(fileRaw).defines)) {
        const def = rec(defRaw);
        const defName = str(def.name);
        if (defName === null) continue;
        const distinct: string[] = [];
        for (const item of arr(def.distinct_values)) {
          const s = str(item);
          if (s !== null) distinct.push(s);
        }
        defines.push({ name: defName, value: str(def.value), distinct_values: distinct });
      }
    }
    packs.push({ name, sidecar_options: sidecar, defines });
  }
  packs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const glRaw = rec(sp.gl_errors);
  const byMessageRaw = rec(glRaw.by_message);
  const byMessage: Record<string, number> = {};
  for (const key of Object.keys(byMessageRaw).sort()) {
    const value = num(byMessageRaw[key]);
    if (value !== null) byMessage[key] = value;
  }

  const hooks = rec(sp.render_hooks);
  const candidates: FixAuditReport["depth_blit_candidates"] = [];
  for (const itemRaw of arr(hooks.depth_blit_candidates)) {
    const item = rec(itemRaw);
    const jar = str(item.jar);
    const cls = str(item.class);
    const method = str(item.method);
    const kind = str(item.kind);
    if (jar !== null && cls !== null && method !== null) {
      candidates.push({ jar, class: cls, method, kind: kind ?? "" });
    }
  }

  let optionsRenderDistance: number | null = null;
  const optionsRaw = rec(rec(sp.options).values);
  const rdRaw = optionsRaw["renderDistance"];
  if (typeof rdRaw === "string" && Number.isFinite(Number(rdRaw))) optionsRenderDistance = Number(rdRaw);

  const turboRaw = rec(sp.turbofps);
  const turboFields = rec(turboRaw.fields);
  const sparkRaw = rec(rec(root.spark_auditor).spark_profile_summary);
  const sparkServerRaw = rec(rec(rec(sparkRaw.metrics).server));
  const sparkRenderRaw = rec(rec(rec(sparkRaw.metrics).render));
  const sparkFiles = arr(sparkRaw.files).length;

  return {
    schema_version: schema,
    instance_path: instancePath,
    iris,
    shaderpacks: packs,
    gl_errors: { total: num(glRaw.total) ?? 0, by_message: byMessage },
    depth_blit_candidates: candidates,
    render_forensics_records: num(sp.render_forensics_records) ?? 0,
    options_render_distance: optionsRenderDistance,
    spark_profile: {
      files: sparkFiles,
      server: {
        thread_total_ms: num(sparkServerRaw["thread_total_ms"]),
        tick_server_ms: num(sparkServerRaw["tick_server_ms"]),
        tick_server_ms_per_tick: num(sparkServerRaw["tick_server_ms_per_tick"]),
        entity_tick_ms: num(sparkServerRaw["entity_tick_ms"]),
        entity_tick_share_of_tick_server_pct: num(sparkServerRaw["entity_tick_share_of_tick_server_pct"]),
        spore_subtree_self_ms: num(sparkServerRaw["spore_subtree_self_ms"]),
        spore_pathfinding_self_ms: num(sparkServerRaw["spore_pathfinding_self_ms"]),
        spore_pathfinding_share_of_entity_tick_pct: num(sparkServerRaw["spore_pathfinding_share_of_entity_tick_pct"]),
        immersive_seasons_on_world_tick_ms: num(sparkServerRaw["immersive_seasons_on_world_tick_ms"]),
        immersive_seasons_share_of_tick_server_pct: num(sparkServerRaw["immersive_seasons_share_of_tick_server_pct"]),
        immersive_seasons_chunk_blocking_ms: num(sparkServerRaw["immersive_seasons_chunk_blocking_ms"]),
        immersive_seasons_park_ms: num(sparkServerRaw["immersive_seasons_park_ms"]),
        flowing_fluids_fluid_tick_ms: num(sparkServerRaw["flowing_fluids_fluid_tick_ms"]),
        flowing_fluids_fluid_tick_share_of_thread_pct: num(sparkServerRaw["flowing_fluids_fluid_tick_share_of_thread_pct"]),
        flowing_fluids_in_tick_server_ms: num(sparkServerRaw["flowing_fluids_in_tick_server_ms"]),
        flowing_fluids_in_tick_server_share_pct: num(sparkServerRaw["flowing_fluids_in_tick_server_share_pct"]),
        flowing_fluids_postgen_tick_ms: num(sparkServerRaw["flowing_fluids_postgen_tick_ms"]),
        flowing_fluids_connected_search_self_ms: num(sparkServerRaw["flowing_fluids_connected_search_self_ms"]),
      },
      render: {
        thread_total_ms: num(sparkRenderRaw["thread_total_ms"]),
        gpu_sync_wait_ms: num(sparkRenderRaw["gpu_sync_wait_ms"]),
        compute_face_normal_ms: num(sparkRenderRaw["compute_face_normal_ms"]),
        buffer_add_vertex_ms: num(sparkRenderRaw["buffer_add_vertex_ms"]),
        entity_shader_self_ms: num(sparkRenderRaw["entity_shader_self_ms"]),
        entity_shader_share_pct: num(sparkRenderRaw["entity_shader_share_pct"]),
      },
    },
    turbofps: {
      exists: bool(turboRaw.exists) ?? false,
      shadow_entity_distance: num(turboFields["shadowEntityDistance"]),
      shadow_block_entity_distance: num(turboFields["shadowBlockEntityDistance"]),
    },
  };
}
