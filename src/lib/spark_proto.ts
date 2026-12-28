import { readFileSync } from "node:fs";
import { sha256Hex } from "./util.ts";

/**
 * Native Spark `.sparkprofile` reader (protobuf wire format, no codegen, no dependencies).
 *
 * Schema source: lucko/spark `spark-common/src/main/proto/spark/spark_sampler.proto`
 * (SamplerData: metadata=1, threads=2, time_windows=6; SamplerMetadata: start_time=2,
 * interval=3, end_time=11, number_of_ticks=12; ThreadNode: name=1, children=3,
 * times=4, children_refs=5; StackTraceNode: class_name=3, method_name=4,
 * parent_line_number=5, line_number=6, method_desc=7, times=8, children_refs=9).
 *
 * The exporter writes children post-order: a node's children_refs point at nodes with a
 * lower index in the same thread's array, so self time is `sum(times) - sum(total(child))`.
 * Every aggregation here is sorted deterministically (time desc, then label asc).
 */

// ---------------------------------------------------------------------------
// Wire decoding
// ---------------------------------------------------------------------------

interface WireField {
  field: number;
  wire: number;
  varint: bigint | null;
  bytes: Buffer | null;
}

function readVarint(buf: Buffer, offset: number): { value: bigint; next: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos] ?? 0;
    pos += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
    if (shift > 63n) return null;
  }
  return null;
}

function asVarint(f: WireField): bigint {
  if (f.wire !== 0 || f.varint === null) {
    throw new Error(`spark profile: field ${f.field} expected varint (wire 0), got wire ${f.wire}`);
  }
  return f.varint;
}

function asBytes(f: WireField): Buffer {
  if (f.bytes === null) {
    throw new Error(`spark profile: field ${f.field} has no bytes payload (wire ${f.wire})`);
  }
  return f.bytes;
}

function decodeFields(buf: Buffer): WireField[] {
  const out: WireField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (tag === null) throw new Error(`spark profile: truncated tag varint at byte ${pos}`);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (field === 0) throw new Error(`spark profile: invalid field number 0 at byte ${pos}`);
    if (wire === 0) {
      const v = readVarint(buf, pos);
      if (v === null) throw new Error(`spark profile: truncated varint value for field ${field} at byte ${pos}`);
      out.push({ field, wire, varint: v.value, bytes: null });
      pos = v.next;
    } else if (wire === 1) {
      if (pos + 8 > buf.length) throw new Error(`spark profile: truncated fixed64 for field ${field} at byte ${pos}`);
      out.push({ field, wire, varint: null, bytes: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      if (len === null) throw new Error(`spark profile: truncated length varint for field ${field} at byte ${pos}`);
      const n = Number(len.value);
      if (!Number.isSafeInteger(n) || n < 0 || pos + n > buf.length) {
        throw new Error(`spark profile: length-delimited field ${field} out of range at byte ${pos}`);
      }
      const start = len.next;
      out.push({ field, wire, varint: null, bytes: buf.subarray(start, start + n) });
      pos = start + n;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) throw new Error(`spark profile: truncated fixed32 for field ${field} at byte ${pos}`);
      out.push({ field, wire, varint: null, bytes: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`spark profile: unsupported wire type ${wire} for field ${field} at byte ${pos}`);
    }
  }
  return out;
}

function pushDoubles(out: number[], f: WireField): void {
  if (f.wire === 1) {
    out.push(asBytes(f).readDoubleLE(0));
  } else if (f.wire === 2) {
    const b = asBytes(f);
    for (let i = 0; i + 8 <= b.length; i += 8) out.push(b.readDoubleLE(i));
  }
}

function pushInts(out: number[], f: WireField): void {
  if (f.wire === 0) {
    out.push(Number(asVarint(f)));
  } else if (f.wire === 2) {
    const b = asBytes(f);
    let pos = 0;
    while (pos < b.length) {
      const v = readVarint(b, pos);
      if (v === null) throw new Error("spark profile: truncated packed varint");
      out.push(Number(v.value));
      pos = v.next;
    }
  }
}

// ---------------------------------------------------------------------------
// Decoded model
// ---------------------------------------------------------------------------

export interface SparkProfileMetadata {
  start_time_ms: number | null;
  end_time_ms: number | null;
  interval_ms: number | null;
  number_of_ticks: number | null;
}

export interface SparkProfileNode {
  class_name: string;
  method_name: string;
  line_number: number | null;
  parent_line_number: number | null;
  method_desc: string | null;
  times: number[];
  children_refs: number[];
  total_ms: number;
  self_ms: number;
}

export interface SparkProfileThread {
  name: string;
  nodes: SparkProfileNode[];
  roots: number[];
  total_ms: number;
}

export interface SparkProfileData {
  metadata: SparkProfileMetadata;
  time_windows: number[];
  threads: SparkProfileThread[];
  invalid_refs: number;
  bytes: number;
  sha256: string;
}

function parseMetadata(buf: Buffer): SparkProfileMetadata {
  let start: number | null = null;
  let end: number | null = null;
  let interval: number | null = null;
  let ticks: number | null = null;
  for (const f of decodeFields(buf)) {
    if (f.wire !== 0) continue;
    const v = Number(asVarint(f));
    if (f.field === 2) start = v;
    else if (f.field === 3) interval = v;
    else if (f.field === 11) end = v;
    else if (f.field === 12) ticks = v;
  }
  return { start_time_ms: start, end_time_ms: end, interval_ms: interval, number_of_ticks: ticks };
}

function decodeNode(buf: Buffer): SparkProfileNode {
  let className = "";
  let methodName = "";
  let line: number | null = null;
  let parentLine: number | null = null;
  let desc: string | null = null;
  const times: number[] = [];
  const refs: number[] = [];
  for (const f of decodeFields(buf)) {
    if (f.field === 3 && f.wire === 2) className = asBytes(f).toString("utf8");
    else if (f.field === 4 && f.wire === 2) methodName = asBytes(f).toString("utf8");
    else if (f.field === 5 && f.wire === 0) parentLine = Number(asVarint(f));
    else if (f.field === 6 && f.wire === 0) line = Number(asVarint(f));
    else if (f.field === 7 && f.wire === 2) desc = asBytes(f).toString("utf8");
    else if (f.field === 8) pushDoubles(times, f);
    else if (f.field === 9) pushInts(refs, f);
  }
  let total = 0;
  for (const t of times) total += t;
  return {
    class_name: className,
    method_name: methodName,
    line_number: line,
    parent_line_number: parentLine,
    method_desc: desc,
    times,
    children_refs: refs,
    total_ms: total,
    self_ms: total,
  };
}

function decodeThread(buf: Buffer, invalidRefs: { count: number }): SparkProfileThread {
  let name = "";
  const childBufs: Buffer[] = [];
  const roots: number[] = [];
  const times: number[] = [];
  for (const f of decodeFields(buf)) {
    if (f.field === 1 && f.wire === 2) name = asBytes(f).toString("utf8");
    else if (f.field === 3 && f.wire === 2) childBufs.push(asBytes(f));
    else if (f.field === 4) pushDoubles(times, f);
    else if (f.field === 5) pushInts(roots, f);
  }
  const nodes = childBufs.map((b) => decodeNode(b));
  for (const node of nodes) {
    let childrenTotal = 0;
    for (const ref of node.children_refs) {
      const child = nodes[ref];
      if (child === undefined) {
        invalidRefs.count += 1;
        continue;
      }
      childrenTotal += child.total_ms;
    }
    node.self_ms = node.total_ms - childrenTotal;
  }
  let total = 0;
  for (const ref of roots) {
    const root = nodes[ref];
    if (root === undefined) {
      invalidRefs.count += 1;
      continue;
    }
    total += root.total_ms;
  }
  return { name, nodes, roots, total_ms: total };
}

export function decodeSparkProfile(buf: Buffer): SparkProfileData {
  let metadata: SparkProfileMetadata = {
    start_time_ms: null,
    end_time_ms: null,
    interval_ms: null,
    number_of_ticks: null,
  };
  const threadBufs: Buffer[] = [];
  const windows: number[] = [];
  for (const f of decodeFields(buf)) {
    if (f.field === 1 && f.wire === 2) metadata = parseMetadata(asBytes(f));
    else if (f.field === 2 && f.wire === 2) threadBufs.push(asBytes(f));
    else if (f.field === 6) pushInts(windows, f);
  }
  const invalidRefs = { count: 0 };
  const threads = threadBufs.map((b) => decodeThread(b, invalidRefs));
  return {
    metadata,
    time_windows: windows,
    threads,
    invalid_refs: invalidRefs.count,
    bytes: buf.length,
    sha256: "",
  };
}

export function readSparkProfileFile(filePath: string): SparkProfileData {
  const buf = readFileSync(filePath);
  const profile = decodeSparkProfile(buf);
  profile.sha256 = sha256Hex(buf);
  return profile;
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function labelOf(node: SparkProfileNode): string {
  if (node.class_name.length === 0 && node.method_name.length === 0) return "(unknown)";
  return `${node.class_name}#${node.method_name}`;
}

export interface SparkTimeEntry {
  label: string;
  self_ms: number;
  inclusive_ms: number;
}

export interface SparkThreadSummary {
  thread: string;
  nodes: number;
  total_ms: number;
  top_self: SparkTimeEntry[];
  top_inclusive: SparkTimeEntry[];
}

export interface SparkProfileFileSummary {
  file: string;
  bytes: number;
  sha256: string;
  interval_ms: number | null;
  number_of_ticks: number | null;
  start_time_ms: number | null;
  end_time_ms: number | null;
  time_windows: number[];
  threads_total: number;
  invalid_refs: number;
  server: SparkThreadSummary | null;
  render: SparkThreadSummary | null;
}

export interface SparkSubsystemEntry {
  name: string;
  self_ms: number;
  share_of_entity_tick_pct: number | null;
}

export interface SparkProfileServerMetrics {
  thread_total_ms: number;
  tick_server_ms: number;
  tick_server_ms_per_tick: number | null;
  entity_tick_ms: number;
  entity_tick_share_of_tick_server_pct: number | null;
  spore_subtree_self_ms: number;
  spore_subtree_self_share_of_tick_server_pct: number | null;
  spore_under_entity_tick_self_ms: number;
  spore_pathfinding_self_ms: number;
  spore_pathfinding_share_of_entity_tick_pct: number | null;
  spore_pathfinding_share_of_spore_self_pct: number | null;
  subsystems_under_entity_tick: SparkSubsystemEntry[];
  immersive_seasons_on_world_tick_ms: number;
  immersive_seasons_share_of_tick_server_pct: number | null;
  immersive_seasons_chunk_blocking_ms: number;
  immersive_seasons_park_ms: number;
  flowing_fluids_fluid_tick_ms: number;
  flowing_fluids_fluid_tick_share_of_thread_pct: number | null;
  flowing_fluids_in_tick_server_ms: number;
  flowing_fluids_in_tick_server_share_pct: number | null;
  flowing_fluids_postgen_tick_ms: number;
  flowing_fluids_connected_search_self_ms: number;
}

export interface SparkProfileRenderMetrics {
  thread_total_ms: number;
  gpu_sync_wait_ms: number;
  gpu_sync_wait_share_pct: number | null;
  compute_face_normal_ms: number;
  buffer_add_vertex_ms: number;
  entity_shader_self_ms: number;
  entity_shader_share_pct: number | null;
  spore_subtree_self_ms: number;
  spore_subtree_share_pct: number | null;
  spore_renderers: SparkTimeEntry[];
}

export interface SparkNativeSuspectFinding {
  suspect_id: string;
  label: string;
  remediation?: string;
  matches: number;
  total_ms: number;
  top_nodes: Array<{ node: string; ms: number }>;
}

/** A suspect pattern (rules/known_patterns.json profiler.suspects) applied to native profile nodes. */
export interface SparkNativeSuspect {
  id: string;
  label: string;
  patterns: string[];
  remediation?: string;
}

export interface SparkProfileSummary {
  files: SparkProfileFileSummary[];
  metrics: {
    server: SparkProfileServerMetrics;
    render: SparkProfileRenderMetrics;
  };
  notes: string[];
  skipped_reason: string | null;
  suspect_findings: SparkNativeSuspectFinding[];
}

const SPORE_PREFIX = "com.Harbinger.Spore.";
const PATHFINDER_PREFIX = "net.minecraft.world.level.pathfinder.";
const SPORE_CLIENT_PREFIX = "com.Harbinger.Spore.Client.";
const IMMERSIVE_SEASONS_CLASS = "net.cerealcamera.immersive_seasons.ImmersiveSeasonsEvents";
const FLOWING_FLUIDS_SEARCH_CLASS = "traben.flowing_fluids.FFFluidUtils$ConnectedPlaceSearch";

const TOP_SELF_LIMIT = 20;
const TOP_INCLUSIVE_LIMIT = 15;
const SUBSYSTEM_LIMIT = 12;
const SPORE_RENDERER_LIMIT = 10;

function pct(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return round2((part / whole) * 100);
}

function compareEntries(a: SparkTimeEntry, b: SparkTimeEntry): number {
  if (b.self_ms !== a.self_ms) return b.self_ms - a.self_ms;
  if (b.inclusive_ms !== a.inclusive_ms) return b.inclusive_ms - a.inclusive_ms;
  return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
}

function aggregateLabels(nodes: SparkProfileNode[]): Map<string, { self: number; inclusive: number }> {
  const map = new Map<string, { self: number; inclusive: number }>();
  for (const node of nodes) {
    const label = labelOf(node);
    const entry = map.get(label);
    if (entry === undefined) map.set(label, { self: node.self_ms, inclusive: node.total_ms });
    else {
      entry.self += node.self_ms;
      entry.inclusive += node.total_ms;
    }
  }
  return map;
}

function topBySelf(nodes: SparkProfileNode[], limit: number): SparkTimeEntry[] {
  const entries: SparkTimeEntry[] = [];
  for (const [label, v] of aggregateLabels(nodes)) {
    entries.push({ label, self_ms: round2(v.self), inclusive_ms: round2(v.inclusive) });
  }
  entries.sort(compareEntries);
  return entries.slice(0, limit);
}

function topByInclusive(nodes: SparkProfileNode[], limit: number): SparkTimeEntry[] {
  const entries: SparkTimeEntry[] = [];
  for (const [label, v] of aggregateLabels(nodes)) {
    entries.push({ label, self_ms: round2(v.self), inclusive_ms: round2(v.inclusive) });
  }
  entries.sort((a, b) => {
    if (b.inclusive_ms !== a.inclusive_ms) return b.inclusive_ms - a.inclusive_ms;
    if (b.self_ms !== a.self_ms) return b.self_ms - a.self_ms;
    return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  });
  return entries.slice(0, limit);
}

function summarizeThread(thread: SparkProfileThread): SparkThreadSummary {
  return {
    thread: thread.name,
    nodes: thread.nodes.length,
    total_ms: round2(thread.total_ms),
    top_self: topBySelf(thread.nodes, TOP_SELF_LIMIT),
    top_inclusive: topByInclusive(thread.nodes, TOP_INCLUSIVE_LIMIT),
  };
}

/** Indices of every node reachable from `starts` (deduplicated, children_refs followed). */
function subtree(nodes: SparkProfileNode[], starts: number[]): Set<number> {
  const out = new Set<number>();
  const stack: number[] = [];
  for (const start of starts) {
    if (start >= 0 && start < nodes.length && !out.has(start)) {
      out.add(start);
      stack.push(start);
    }
  }
  while (stack.length > 0) {
    const index = stack.pop();
    if (index === undefined) break;
    const node = nodes[index];
    if (node === undefined) continue;
    for (const ref of node.children_refs) {
      if (ref >= 0 && ref < nodes.length && !out.has(ref)) {
        out.add(ref);
        stack.push(ref);
      }
    }
  }
  return out;
}

function packageGroup(className: string): string {
  if (className.length === 0) return "(unknown)";
  if (className.startsWith(PATHFINDER_PREFIX)) return "net.minecraft.world.level.pathfinder";
  if (className.startsWith(SPORE_PREFIX)) return "com.Harbinger.Spore";
  const parts = className.split(".");
  if (parts.length <= 1) return "(unknown)";
  // Up to five package segments, never the class name itself (the last segment).
  const take = Math.min(5, parts.length - 1);
  return parts.slice(0, take).join(".");
}

interface ServerAccumulator {
  files: number;
  thread_total_ms: number;
  tick_server_ms: number;
  entity_tick_ms: number;
  spore_self_ms: number;
  spore_under_entity_tick_self_ms: number;
  spore_pathfinding_self_ms: number;
  ticks: number;
  subsystem_self: Map<string, number>;
  immersive_seasons_on_world_tick_ms: number;
  immersive_seasons_chunk_blocking_ms: number;
  immersive_seasons_park_ms: number;
  flowing_fluids_fluid_tick_ms: number;
  flowing_fluids_in_tick_server_ms: number;
  flowing_fluids_postgen_tick_ms: number;
  flowing_fluids_connected_search_self_ms: number;
}

interface RenderAccumulator {
  files: number;
  thread_total_ms: number;
  gpu_sync_wait_ms: number;
  compute_face_normal_ms: number;
  buffer_add_vertex_ms: number;
  spore_subtree_self_ms: number;
  spore_renderer_self: Map<string, { self: number; inclusive: number }>;
}

function emptyServerAccumulator(): ServerAccumulator {
  return {
    files: 0,
    thread_total_ms: 0,
    tick_server_ms: 0,
    entity_tick_ms: 0,
    spore_self_ms: 0,
    spore_under_entity_tick_self_ms: 0,
    spore_pathfinding_self_ms: 0,
    ticks: 0,
    subsystem_self: new Map<string, number>(),
    immersive_seasons_on_world_tick_ms: 0,
    immersive_seasons_chunk_blocking_ms: 0,
    immersive_seasons_park_ms: 0,
    flowing_fluids_fluid_tick_ms: 0,
    flowing_fluids_in_tick_server_ms: 0,
    flowing_fluids_postgen_tick_ms: 0,
    flowing_fluids_connected_search_self_ms: 0,
  };
}

function emptyRenderAccumulator(): RenderAccumulator {
  return {
    files: 0,
    thread_total_ms: 0,
    gpu_sync_wait_ms: 0,
    compute_face_normal_ms: 0,
    buffer_add_vertex_ms: 0,
    spore_subtree_self_ms: 0,
    spore_renderer_self: new Map<string, { self: number; inclusive: number }>(),
  };
}

function addServerThread(acc: ServerAccumulator, thread: SparkProfileThread): void {
  const nodes = thread.nodes;
  acc.files += 1;
  acc.thread_total_ms += thread.total_ms;

  let tickServer = 0;
  let entityTick = 0;
  const entityTickStarts: number[] = [];
  const tickServerStarts: number[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined) continue;
    if (node.method_name === "tickServer" && node.class_name === "net.minecraft.server.MinecraftServer") {
      tickServer += node.total_ms;
      tickServerStarts.push(i);
    }
    if (node.method_name === "forEach" && node.class_name.endsWith("EntityTickList")) {
      entityTick += node.total_ms;
      entityTickStarts.push(i);
    }
  }
  acc.tick_server_ms += tickServer;
  acc.entity_tick_ms += entityTick;

  const sporeStarts: number[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node !== undefined && node.class_name.startsWith(SPORE_PREFIX)) sporeStarts.push(i);
  }
  const sporeSet = subtree(nodes, sporeStarts);
  const entityTickSet = subtree(nodes, entityTickStarts);

  let sporeSelf = 0;
  let sporePathfindingSelf = 0;
  for (const i of sporeSet) {
    const node = nodes[i];
    if (node === undefined) continue;
    sporeSelf += node.self_ms;
    if (node.class_name.startsWith(PATHFINDER_PREFIX)) sporePathfindingSelf += node.self_ms;
  }
  acc.spore_self_ms += sporeSelf;
  acc.spore_pathfinding_self_ms += sporePathfindingSelf;

  for (const i of entityTickSet) {
    const node = nodes[i];
    if (node === undefined) continue;
    if (sporeSet.has(i)) acc.spore_under_entity_tick_self_ms += node.self_ms;
    const group = packageGroup(node.class_name);
    acc.subsystem_self.set(group, (acc.subsystem_self.get(group) ?? 0) + node.self_ms);
  }

  // Immersive Seasons post-tick snow/freeze logic (Level-1 budget candidate): inclusive time of
  // ImmersiveSeasonsEvents#onWorldTick; inside its subtree the synchronous chunk wait
  // (ServerChunkCache#getChunkBlocking) and the parked time (Unsafe#park self).
  const isStarts: number[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node !== undefined && node.class_name === IMMERSIVE_SEASONS_CLASS && node.method_name === "onWorldTick") {
      isStarts.push(i);
      acc.immersive_seasons_on_world_tick_ms += node.total_ms;
    }
  }
  for (const i of subtree(nodes, isStarts)) {
    const node = nodes[i];
    if (node === undefined) continue;
    if (node.class_name === "net.minecraft.server.level.ServerChunkCache" && node.method_name === "getChunkBlocking") {
      acc.immersive_seasons_chunk_blocking_ms += node.total_ms;
    }
    if (node.class_name === "jdk.internal.misc.Unsafe" && node.method_name === "park") {
      acc.immersive_seasons_park_ms += node.self_ms;
    }
  }

  // Flowing Fluids: inclusive time of every FlowingFluid#tick node, split by whether it is inside
  // the tickServer subtree (scheduled fluid ticks via ServerLevel#tickFluid) or outside it
  // (chunk post-generation fluid ticks drained by MinecraftServer#waitUntilNextTick), plus the
  // connected-place search self time.
  const tickServerSet = subtree(nodes, tickServerStarts);
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined) continue;
    if (node.class_name === "net.minecraft.world.level.material.FlowingFluid" && node.method_name === "tick") {
      acc.flowing_fluids_fluid_tick_ms += node.total_ms;
      if (tickServerSet.has(i)) acc.flowing_fluids_in_tick_server_ms += node.total_ms;
      else acc.flowing_fluids_postgen_tick_ms += node.total_ms;
    }
    if (node.class_name === FLOWING_FLUIDS_SEARCH_CLASS && node.method_name === "addSurroundingPositions") {
      acc.flowing_fluids_connected_search_self_ms += node.self_ms;
    }
  }
}

function addRenderThread(acc: RenderAccumulator, thread: SparkProfileThread): void {
  const nodes = thread.nodes;
  acc.files += 1;
  acc.thread_total_ms += thread.total_ms;

  let gpuWait = 0;
  let computeFaceNormal = 0;
  let bufferAddVertex = 0;
  const sporeStarts: number[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined) continue;
    if (node.class_name === "org.lwjgl.opengl.GL32C" && node.method_name === "nglClientWaitSync") {
      gpuWait += node.self_ms;
    }
    if (node.class_name === "net.irisshaders.iris.vertices.NormalHelper" && node.method_name === "computeFaceNormal") {
      computeFaceNormal += node.self_ms;
    }
    if (node.class_name === "com.mojang.blaze3d.vertex.BufferBuilder" && node.method_name === "addVertex") {
      bufferAddVertex += node.self_ms;
    }
    if (node.class_name.startsWith(SPORE_PREFIX)) sporeStarts.push(i);
  }
  acc.gpu_sync_wait_ms += gpuWait;
  acc.compute_face_normal_ms += computeFaceNormal;
  acc.buffer_add_vertex_ms += bufferAddVertex;

  const sporeSet = subtree(nodes, sporeStarts);
  for (const i of sporeSet) {
    const node = nodes[i];
    if (node === undefined) continue;
    acc.spore_subtree_self_ms += node.self_ms;
  }
  for (const node of nodes) {
    if (node.method_name !== "render") continue;
    if (!node.class_name.startsWith(SPORE_CLIENT_PREFIX)) continue;
    const label = labelOf(node);
    const entry = acc.spore_renderer_self.get(label);
    if (entry === undefined) acc.spore_renderer_self.set(label, { self: node.self_ms, inclusive: node.total_ms });
    else {
      entry.self += node.self_ms;
      entry.inclusive += node.total_ms;
    }
  }
}

export interface SparkProfileInput {
  file: string;
  profile: SparkProfileData;
}

export function summarizeSparkProfiles(
  inputs: SparkProfileInput[],
  suspects: SparkNativeSuspect[] = [],
): SparkProfileSummary {
  const notes: string[] = [];
  const files: SparkProfileFileSummary[] = [];
  const suspectAcc = new Map<string, { label: string; remediation?: string; matches: number; total_ms: number; top: Map<string, number> }>();
  const serverAcc = emptyServerAccumulator();
  const renderAcc = emptyRenderAccumulator();

  for (const input of inputs) {
    const profile = input.profile;
    const serverThread = profile.threads.find((t) => t.name === "Server thread") ?? null;
    const renderThread = profile.threads.find((t) => t.name === "Render thread") ?? null;
    files.push({
      file: input.file,
      bytes: profile.bytes,
      sha256: profile.sha256,
      interval_ms: profile.metadata.interval_ms,
      number_of_ticks: profile.metadata.number_of_ticks,
      start_time_ms: profile.metadata.start_time_ms,
      end_time_ms: profile.metadata.end_time_ms,
      time_windows: [...profile.time_windows],
      threads_total: profile.threads.length,
      invalid_refs: profile.invalid_refs,
      server: serverThread === null ? null : summarizeThread(serverThread),
      render: renderThread === null ? null : summarizeThread(renderThread),
    });
    if (profile.invalid_refs > 0) {
      notes.push(`${input.file}: ${profile.invalid_refs} children_refs/root index(es) outside the node array were ignored.`);
    }
    if (serverThread === null) notes.push(`${input.file}: no thread named "Server thread".`);
    else addServerThread(serverAcc, serverThread);
    if (renderThread === null) notes.push(`${input.file}: no thread named "Render thread".`);
    else addRenderThread(renderAcc, renderThread);
    if (profile.metadata.number_of_ticks !== null) serverAcc.ticks += profile.metadata.number_of_ticks;
    if (suspects.length > 0) {
      for (const thread of profile.threads) {
        for (const node of thread.nodes) {
          const label = `${node.class_name}#${node.method_name}`;
          for (const suspect of suspects) {
            if (!suspect.patterns.some((pattern) => label.includes(pattern))) continue;
            let entry = suspectAcc.get(suspect.id);
            if (entry === undefined) {
              entry = { label: suspect.label, matches: 0, total_ms: 0, top: new Map<string, number>() };
              if (suspect.remediation !== undefined) entry.remediation = suspect.remediation;
              suspectAcc.set(suspect.id, entry);
            }
            entry.matches += 1;
            entry.total_ms += node.total_ms;
            entry.top.set(label, (entry.top.get(label) ?? 0) + node.total_ms);
          }
        }
      }
    }
  }

  const suspectFindings: SparkNativeSuspectFinding[] = [];
  for (const [id, entry] of suspectAcc) {
    const finding: SparkNativeSuspectFinding = {
      suspect_id: id,
      label: entry.label,
      matches: entry.matches,
      total_ms: round2(entry.total_ms),
      top_nodes: [...entry.top.entries()]
        .map(([node, ms]) => ({ node, ms: round2(ms) }))
        .sort((a, b) => (b.ms !== a.ms ? b.ms - a.ms : a.node < b.node ? -1 : a.node > b.node ? 1 : 0))
        .slice(0, 5),
    };
    if (entry.remediation !== undefined) finding.remediation = entry.remediation;
    suspectFindings.push(finding);
  }
  suspectFindings.sort((a, b) => (b.total_ms !== a.total_ms ? b.total_ms - a.total_ms : a.suspect_id < b.suspect_id ? -1 : 1));

  const subsystems: SparkSubsystemEntry[] = [];
  for (const [name, self] of serverAcc.subsystem_self) {
    subsystems.push({
      name,
      self_ms: round2(self),
      share_of_entity_tick_pct: pct(self, serverAcc.entity_tick_ms),
    });
  }
  subsystems.sort((a, b) => {
    if (b.self_ms !== a.self_ms) return b.self_ms - a.self_ms;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  const sporeRenderers: SparkTimeEntry[] = [];
  for (const [label, v] of renderAcc.spore_renderer_self) {
    sporeRenderers.push({ label, self_ms: round2(v.self), inclusive_ms: round2(v.inclusive) });
  }
  sporeRenderers.sort((a, b) => {
    if (b.inclusive_ms !== a.inclusive_ms) return b.inclusive_ms - a.inclusive_ms;
    if (b.self_ms !== a.self_ms) return b.self_ms - a.self_ms;
    return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  });

  const entityShaderSelf = renderAcc.compute_face_normal_ms + renderAcc.buffer_add_vertex_ms;
  const serverThreadTotal = serverAcc.thread_total_ms;
  const renderThreadTotal = renderAcc.thread_total_ms;

  return {
    files,
    metrics: {
      server: {
        thread_total_ms: round2(serverThreadTotal),
        tick_server_ms: round2(serverAcc.tick_server_ms),
        tick_server_ms_per_tick:
          serverAcc.ticks > 0 ? round2(serverAcc.tick_server_ms / serverAcc.ticks) : null,
        entity_tick_ms: round2(serverAcc.entity_tick_ms),
        entity_tick_share_of_tick_server_pct: pct(serverAcc.entity_tick_ms, serverAcc.tick_server_ms),
        spore_subtree_self_ms: round2(serverAcc.spore_self_ms),
        spore_subtree_self_share_of_tick_server_pct: pct(serverAcc.spore_self_ms, serverAcc.tick_server_ms),
        spore_under_entity_tick_self_ms: round2(serverAcc.spore_under_entity_tick_self_ms),
        spore_pathfinding_self_ms: round2(serverAcc.spore_pathfinding_self_ms),
        spore_pathfinding_share_of_entity_tick_pct: pct(serverAcc.spore_pathfinding_self_ms, serverAcc.entity_tick_ms),
        spore_pathfinding_share_of_spore_self_pct: pct(serverAcc.spore_pathfinding_self_ms, serverAcc.spore_self_ms),
        subsystems_under_entity_tick: subsystems.slice(0, SUBSYSTEM_LIMIT),
        immersive_seasons_on_world_tick_ms: round2(serverAcc.immersive_seasons_on_world_tick_ms),
        immersive_seasons_share_of_tick_server_pct: pct(serverAcc.immersive_seasons_on_world_tick_ms, serverAcc.tick_server_ms),
        immersive_seasons_chunk_blocking_ms: round2(serverAcc.immersive_seasons_chunk_blocking_ms),
        immersive_seasons_park_ms: round2(serverAcc.immersive_seasons_park_ms),
        flowing_fluids_fluid_tick_ms: round2(serverAcc.flowing_fluids_fluid_tick_ms),
        flowing_fluids_fluid_tick_share_of_thread_pct: pct(serverAcc.flowing_fluids_fluid_tick_ms, serverThreadTotal),
        flowing_fluids_in_tick_server_ms: round2(serverAcc.flowing_fluids_in_tick_server_ms),
        flowing_fluids_in_tick_server_share_pct: pct(serverAcc.flowing_fluids_in_tick_server_ms, serverAcc.tick_server_ms),
        flowing_fluids_postgen_tick_ms: round2(serverAcc.flowing_fluids_postgen_tick_ms),
        flowing_fluids_connected_search_self_ms: round2(serverAcc.flowing_fluids_connected_search_self_ms),
      },
      render: {
        thread_total_ms: round2(renderThreadTotal),
        gpu_sync_wait_ms: round2(renderAcc.gpu_sync_wait_ms),
        gpu_sync_wait_share_pct: pct(renderAcc.gpu_sync_wait_ms, renderThreadTotal),
        compute_face_normal_ms: round2(renderAcc.compute_face_normal_ms),
        buffer_add_vertex_ms: round2(renderAcc.buffer_add_vertex_ms),
        entity_shader_self_ms: round2(entityShaderSelf),
        entity_shader_share_pct: pct(entityShaderSelf, renderThreadTotal),
        spore_subtree_self_ms: round2(renderAcc.spore_subtree_self_ms),
        spore_subtree_share_pct: pct(renderAcc.spore_subtree_self_ms, renderThreadTotal),
        spore_renderers: sporeRenderers.slice(0, SPORE_RENDERER_LIMIT),
      },
    },
    notes: notes.sort(),
    skipped_reason:
      inputs.length === 0
        ? "No native spark .sparkprofile files found (searched config/spark, spark, logs for *.sparkprofile, or pass --profile <file>)."
        : null,
    suspect_findings: suspectFindings,
  };
}
