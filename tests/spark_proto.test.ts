import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeSparkProfile, summarizeSparkProfiles } from "../src/lib/spark_proto.ts";
import type { SparkProfileData } from "../src/lib/spark_proto.ts";
import { parseRulesJson } from "../src/lib/rules.ts";
import { auditSpark } from "../src/4_spark_auditor.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const REAL_PROFILE = "/mnt/c/Users/Aidor/Downloads/iIejGuBWVl.sparkprofile";

// ---------------------------------------------------------------------------
// Minimal protobuf encoder for synthetic SamplerData fixtures
// ---------------------------------------------------------------------------

function varint(value: number | bigint): Buffer {
  let v = BigInt(value);
  const bytes: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    bytes.push(b);
  } while (v > 0n);
  return Buffer.from(bytes);
}

function fieldVarint(field: number, value: number | bigint): Buffer {
  return Buffer.concat([varint((field << 3) | 0), varint(value)]);
}

function fieldBytes(field: number, payload: Buffer): Buffer {
  return Buffer.concat([varint((field << 3) | 2), varint(payload.length), payload]);
}

function fieldString(field: number, text: string): Buffer {
  return fieldBytes(field, Buffer.from(text, "utf8"));
}

function packedDoubles(field: number, values: number[]): Buffer {
  const b = Buffer.alloc(values.length * 8);
  for (let i = 0; i < values.length; i += 1) b.writeDoubleLE(values[i] ?? 0, i * 8);
  return fieldBytes(field, b);
}

function packedVarints(field: number, values: number[]): Buffer {
  return fieldBytes(field, Buffer.concat(values.map((v) => varint(v))));
}

interface NodeSpec {
  className: string;
  methodName: string;
  times: number[];
  refs: number[];
  line?: number;
}

function encodeNode(spec: NodeSpec): Buffer {
  const parts: Buffer[] = [fieldString(3, spec.className), fieldString(4, spec.methodName)];
  if (spec.line !== undefined) parts.push(fieldVarint(6, spec.line));
  parts.push(packedDoubles(8, spec.times));
  parts.push(packedVarints(9, spec.refs));
  return Buffer.concat(parts);
}

function encodeThread(name: string, nodes: NodeSpec[], roots: number[]): Buffer {
  const parts: Buffer[] = [fieldString(1, name)];
  for (const node of nodes) parts.push(fieldBytes(3, encodeNode(node)));
  parts.push(packedVarints(5, roots));
  return Buffer.concat(parts);
}

const SERVER_NODES: NodeSpec[] = [
  // 0: Infected#aiStep -> 1
  { className: "com.Harbinger.Spore.Sentities.BaseEntities.Infected", methodName: "aiStep", times: [50], refs: [1] },
  // 1: checkNeighbourBlocks -> 2, total 40, self 30
  {
    className: "net.minecraft.world.level.pathfinder.WalkNodeEvaluator",
    methodName: "checkNeighbourBlocks",
    times: [30, 10],
    refs: [2],
    line: 155,
  },
  // 2: getBlockState, total 10, self 10
  {
    className: "net.minecraft.world.level.pathfinder.PathfindingContext",
    methodName: "getBlockState",
    times: [10],
    refs: [],
    line: 43,
  },
  // 3: EntityTickList#forEach -> 0, total 70, self 20
  { className: "net.minecraft.world.level.entity.EntityTickList", methodName: "forEach", times: [70], refs: [0] },
  // 4: tickServer -> 3, total 100, self 30 (root)
  { className: "net.minecraft.server.MinecraftServer", methodName: "tickServer", times: [100], refs: [3] },
];

const RENDER_NODES: NodeSpec[] = [
  // 0: computeFaceNormal, self 20
  {
    className: "net.irisshaders.iris.vertices.NormalHelper",
    methodName: "computeFaceNormal",
    times: [20],
    refs: [],
  },
  // 1: addVertex, self 10
  { className: "com.mojang.blaze3d.vertex.BufferBuilder", methodName: "addVertex", times: [10], refs: [] },
  // 2: spore renderer -> 0,1, total 50, self 20
  {
    className: "com.Harbinger.Spore.Client.Renderers.NaiadRenderer",
    methodName: "render",
    times: [50],
    refs: [0, 1],
  },
  // 3: GPU sync wait, self 30
  { className: "org.lwjgl.opengl.GL32C", methodName: "nglClientWaitSync", times: [30], refs: [] },
  // 4: root -> 2,3, total 110, self 30
  { className: "net.minecraft.client.Minecraft", methodName: "run", times: [110], refs: [2, 3] },
];

function encodeMetadata(start: number, interval: number, end: number, ticks: number): Buffer {
  return Buffer.concat([fieldVarint(2, start), fieldVarint(3, interval), fieldVarint(11, end), fieldVarint(12, ticks)]);
}

function syntheticSampler(): Buffer {
  return Buffer.concat([
    fieldBytes(1, encodeMetadata(1798238282387, 4000, 1798238415798, 10)),
    fieldBytes(2, encodeThread("Server thread", SERVER_NODES, [4])),
    fieldBytes(2, encodeThread("Render thread", RENDER_NODES, [4])),
    packedVarints(6, [29970638, 29970639, 29970640]),
  ]);
}

function decodedSynthetic(): SparkProfileData {
  return decodeSparkProfile(syntheticSampler());
}

// ---------------------------------------------------------------------------
// Decoder tests
// ---------------------------------------------------------------------------

test("decodeSparkProfile decodes metadata, threads and post-order self time", () => {
  const p = decodedSynthetic();
  assert.equal(p.metadata.start_time_ms, 1798238282387);
  assert.equal(p.metadata.end_time_ms, 1798238415798);
  assert.equal(p.metadata.interval_ms, 4000);
  assert.equal(p.metadata.number_of_ticks, 10);
  assert.deepEqual(p.time_windows, [29970638, 29970639, 29970640]);
  assert.equal(p.threads.length, 2);
  assert.equal(p.invalid_refs, 0);

  const server = p.threads[0];
  assert.ok(server !== undefined);
  assert.equal(server.name, "Server thread");
  assert.equal(server.nodes.length, 5);
  assert.equal(server.total_ms, 100);
  const tickServer = server.nodes[4];
  assert.ok(tickServer !== undefined);
  assert.equal(tickServer.total_ms, 100);
  assert.equal(tickServer.self_ms, 30);
  const checkNeighbour = server.nodes[1];
  assert.ok(checkNeighbour !== undefined);
  assert.equal(checkNeighbour.total_ms, 40);
  assert.equal(checkNeighbour.self_ms, 30);
  assert.equal(checkNeighbour.line_number, 155);
  const getBlockState = server.nodes[2];
  assert.ok(getBlockState !== undefined);
  assert.equal(getBlockState.self_ms, 10);
});

test("decodeSparkProfile rejects truncated protobuf", () => {
  assert.throws(() => decodeSparkProfile(Buffer.from([0xff, 0xff])), /spark profile/);
  assert.throws(() => decodeSparkProfile(Buffer.from([0x0a, 0x7f])), /spark profile/);
});

test("summarizeSparkProfiles computes the server and render metrics", () => {
  const s = summarizeSparkProfiles([{ file: "synthetic.sparkprofile", profile: decodedSynthetic() }]);
  assert.equal(s.skipped_reason, null);
  assert.equal(s.files.length, 1);
  assert.equal(s.files[0]?.threads_total, 2);

  const server = s.metrics.server;
  assert.equal(server.thread_total_ms, 100);
  assert.equal(server.tick_server_ms, 100);
  assert.equal(server.tick_server_ms_per_tick, 10);
  assert.equal(server.entity_tick_ms, 70);
  assert.equal(server.entity_tick_share_of_tick_server_pct, 70);
  assert.equal(server.spore_subtree_self_ms, 50);
  assert.equal(server.spore_subtree_self_share_of_tick_server_pct, 50);
  assert.equal(server.spore_under_entity_tick_self_ms, 50);
  assert.equal(server.spore_pathfinding_self_ms, 40);
  assert.equal(server.spore_pathfinding_share_of_entity_tick_pct, 57.14);
  assert.equal(server.spore_pathfinding_share_of_spore_self_pct, 80);
  assert.deepEqual(
    server.subsystems_under_entity_tick.map((e) => [e.name, e.self_ms]),
    [
      ["net.minecraft.world.level.pathfinder", 40],
      ["net.minecraft.world.level.entity", 20],
      ["com.Harbinger.Spore", 10],
    ],
  );

  const render = s.metrics.render;
  assert.equal(render.thread_total_ms, 110);
  assert.equal(render.gpu_sync_wait_ms, 30);
  assert.equal(render.gpu_sync_wait_share_pct, 27.27);
  assert.equal(render.compute_face_normal_ms, 20);
  assert.equal(render.buffer_add_vertex_ms, 10);
  assert.equal(render.entity_shader_self_ms, 30);
  assert.equal(render.entity_shader_share_pct, 27.27);
  assert.equal(render.spore_subtree_self_ms, 50);
  assert.equal(render.spore_subtree_share_pct, 45.45);
  assert.deepEqual(render.spore_renderers[0], {
    label: "com.Harbinger.Spore.Client.Renderers.NaiadRenderer#render",
    self_ms: 20,
    inclusive_ms: 50,
  });

  const serverSummary = s.files[0]?.server;
  assert.ok(serverSummary !== null && serverSummary !== undefined);
  assert.equal(serverSummary.nodes, 5);
  assert.equal(serverSummary.top_self[0]?.label, "net.minecraft.server.MinecraftServer#tickServer");
  assert.equal(serverSummary.top_self[0]?.self_ms, 30);
  assert.equal(serverSummary.top_self[1]?.label, "net.minecraft.world.level.pathfinder.WalkNodeEvaluator#checkNeighbourBlocks");
  assert.equal(serverSummary.top_self[1]?.self_ms, 30);
});

test("summarizeSparkProfiles extracts Immersive Seasons and Flowing Fluids metrics (inside vs outside tickServer)", () => {
  // Post-order node array (children have lower indices):
  const nodes: NodeSpec[] = [
    // 0: Unsafe#park (self 40)
    { className: "jdk.internal.misc.Unsafe", methodName: "park", times: [40], refs: [] },
    // 1: ServerChunkCache#getChunkBlocking -> 0 (total 40, self 0)
    { className: "net.minecraft.server.level.ServerChunkCache", methodName: "getChunkBlocking", times: [40], refs: [0] },
    // 2: Level#setBlock -> 1 (total 45, self 5)
    { className: "net.minecraft.world.level.Level", methodName: "setBlock", times: [45], refs: [1] },
    // 3: ImmersiveSeasonsEvents#onWorldTick -> 2 (total 50, self 5)
    { className: "net.cerealcamera.immersive_seasons.ImmersiveSeasonsEvents", methodName: "onWorldTick", times: [50], refs: [2] },
    // 4: ConnectedPlaceSearch#addSurroundingPositions (self 6)
    { className: "traben.flowing_fluids.FFFluidUtils$ConnectedPlaceSearch", methodName: "addSurroundingPositions", times: [6], refs: [] },
    // 5: FlowingFluid#tick -> 4 (total 10, self 4) -- inside tickServer
    { className: "net.minecraft.world.level.material.FlowingFluid", methodName: "tick", times: [10], refs: [4] },
    // 6: ServerLevel#tick -> 3,5 (total 60, self 0)
    { className: "net.minecraft.server.level.ServerLevel", methodName: "tick", times: [60], refs: [3, 5] },
    // 7: tickServer -> 6 (total 70, self 10)
    { className: "net.minecraft.server.MinecraftServer", methodName: "tickServer", times: [70], refs: [6] },
    // 8: FlowingFluid#tick (self 30) -- outside tickServer (chunk post-generation)
    { className: "net.minecraft.world.level.material.FlowingFluid", methodName: "tick", times: [30], refs: [] },
    // 9: LevelChunk#postProcessGeneration -> 8 (total 35, self 5)
    { className: "net.minecraft.world.level.chunk.LevelChunk", methodName: "postProcessGeneration", times: [35], refs: [8] },
    // 10: waitUntilNextTick -> 9 (total 40, self 5)
    { className: "net.minecraft.server.MinecraftServer", methodName: "waitUntilNextTick", times: [40], refs: [9] },
    // 11: runServer -> 7,10 (total 110, self 0)
    { className: "net.minecraft.server.MinecraftServer", methodName: "runServer", times: [110], refs: [7, 10] },
  ];
  const buf = Buffer.concat([
    fieldBytes(1, encodeMetadata(1798420763482, 4000, 1798420824302, 10)),
    fieldBytes(2, encodeThread("Server thread", nodes, [11])),
    packedVarints(6, [1, 2]),
  ]);
  const s = summarizeSparkProfiles([{ file: "synthetic-seasons.sparkprofile", profile: decodeSparkProfile(buf) }]);
  const server = s.metrics.server;
  assert.equal(server.thread_total_ms, 110);
  assert.equal(server.tick_server_ms, 70);
  assert.equal(server.tick_server_ms_per_tick, 7);
  assert.equal(server.immersive_seasons_on_world_tick_ms, 50);
  assert.equal(server.immersive_seasons_share_of_tick_server_pct, 71.43);
  assert.equal(server.immersive_seasons_chunk_blocking_ms, 40);
  assert.equal(server.immersive_seasons_park_ms, 40);
  assert.equal(server.flowing_fluids_fluid_tick_ms, 40);
  assert.equal(server.flowing_fluids_fluid_tick_share_of_thread_pct, 36.36);
  assert.equal(server.flowing_fluids_in_tick_server_ms, 10);
  assert.equal(server.flowing_fluids_in_tick_server_share_pct, 14.29);
  assert.equal(server.flowing_fluids_postgen_tick_ms, 30);
  assert.equal(server.flowing_fluids_connected_search_self_ms, 6);
  assert.deepEqual(s.notes, ['synthetic-seasons.sparkprofile: no thread named "Render thread".']);
});

test("summarizeSparkProfiles with no files reports a skipped_reason", () => {
  const s = summarizeSparkProfiles([]);
  assert.equal(s.files.length, 0);
  assert.ok(s.skipped_reason !== null && s.skipped_reason.includes("sparkprofile"));
  assert.equal(s.metrics.server.thread_total_ms, 0);
  assert.equal(s.metrics.server.tick_server_ms_per_tick, null);
});

// ---------------------------------------------------------------------------
// Stage 4 integration: discovery + --profile
// ---------------------------------------------------------------------------

function makeInstance(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-spark-proto-"));
  mkdirSync(path.join(root, "config", "spark"), { recursive: true });
  mkdirSync(path.join(root, "logs"), { recursive: true });
  return root;
}

test("auditSpark auto-discovers *.sparkprofile in config/spark and turns it into spark_profile_summary", () => {
  const rules = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));
  const instance = makeInstance();
  writeFileSync(path.join(instance, "config", "spark", "sample.sparkprofile"), syntheticSampler());
  const summary = auditSpark(instance, rules, { profilePaths: [] });
  assert.equal(summary.profiler.files_scanned, 0);
  assert.equal(summary.spark_profile_summary.files.length, 1);
  const file = summary.spark_profile_summary.files[0];
  assert.ok(file !== undefined);
  assert.equal(file.file, "config/spark/sample.sparkprofile");
  assert.equal(file.interval_ms, 4000);
  assert.equal(file.number_of_ticks, 10);
  assert.equal(summary.spark_profile_summary.metrics.server.tick_server_ms, 100);
  assert.equal(summary.spark_profile_summary.metrics.render.entity_shader_self_ms, 30);
});

test("auditSpark accepts a .sparkprofile passed via --profile outside the instance", () => {
  const rules = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));
  const instance = makeInstance();
  const outside = path.join(mkdtempSync(path.join(os.tmpdir(), "mc-spark-profile-")), "external.sparkprofile");
  writeFileSync(outside, syntheticSampler());
  const summary = auditSpark(instance, rules, { profilePaths: [outside] });
  assert.equal(summary.spark_profile_summary.files.length, 1);
  assert.equal(summary.spark_profile_summary.files[0]?.file, "external.sparkprofile");
});

test("auditSpark --profile replaces auto-discovery so accumulated config/spark profiles are not summed", () => {
  const rules = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));
  const instance = makeInstance();
  writeFileSync(path.join(instance, "config", "spark", "old.sparkprofile"), syntheticSampler());
  const newer = path.join(instance, "config", "spark", "new.sparkprofile");
  writeFileSync(newer, syntheticSampler());
  const summary = auditSpark(instance, rules, { profilePaths: [newer] });
  assert.equal(summary.spark_profile_summary.files.length, 1);
  assert.equal(summary.spark_profile_summary.files[0]?.file, "config/spark/new.sparkprofile");
  // one profile only: thread total 100, not 200 from summing both files
  assert.equal(summary.spark_profile_summary.metrics.server.thread_total_ms, 100);
  assert.equal(summary.spark_profile_summary.metrics.server.tick_server_ms, 100);
  assert.ok(
    summary.spark_profile_summary.notes.some((n) => n.includes("auto-discovered .sparkprofile")),
    JSON.stringify(summary.spark_profile_summary.notes),
  );
});

test("auditSpark --profile with a missing path records a note and skips discovery", () => {
  const rules = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));
  const instance = makeInstance();
  writeFileSync(path.join(instance, "config", "spark", "old.sparkprofile"), syntheticSampler());
  const missing = path.join(instance, "config", "spark", "does-not-exist.sparkprofile");
  const summary = auditSpark(instance, rules, { profilePaths: [missing] });
  assert.equal(summary.spark_profile_summary.files.length, 0);
  assert.ok(
    summary.spark_profile_summary.notes.some((n) => n.includes("--profile path not found")),
    JSON.stringify(summary.spark_profile_summary.notes),
  );
  assert.equal(
    summary.profiler.skipped_reason,
    "No spark profiler JSON exports among the --profile path(s) given.",
  );
});

test("auditSpark still scans JSON exports and a malformed .sparkprofile is a note, not a failure", () => {
  const rules = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));
  const instance = makeInstance();
  writeFileSync(path.join(instance, "config", "spark", "spark-export.json"), JSON.stringify({ node: { className: "x", methodName: "glGetIntegerv" } }));
  writeFileSync(path.join(instance, "config", "spark", "broken.sparkprofile"), Buffer.from([0xff, 0xff]));
  const summary = auditSpark(instance, rules, { profilePaths: [] });
  assert.equal(summary.profiler.files_scanned, 1);
  assert.ok(summary.profiler.findings.some((f) => f.suspect_id === "gl_get_integerv"));
  assert.equal(summary.spark_profile_summary.files.length, 0);
  assert.ok(summary.spark_profile_summary.notes.some((n) => n.includes("could not parse spark profile")));
  assert.equal(
    summary.spark_profile_summary.skipped_reason,
    "All 1 discovered spark .sparkprofile file(s) failed to parse (see notes).",
  );
});

test("real spark profile (when present) decodes to the recorded server/render numbers", (t) => {
  if (!existsSync(REAL_PROFILE)) {
    t.skip(`real profile not present: ${REAL_PROFILE}`);
    return;
  }
  const p = decodeSparkProfile(readFileSync(REAL_PROFILE));
  assert.equal(p.threads.length, 45);
  assert.equal(p.invalid_refs, 0);
  assert.equal(p.metadata.interval_ms, 4000);
  assert.equal(p.metadata.number_of_ticks, 2629);
  const s = summarizeSparkProfiles([{ file: "iIejGuBWVl.sparkprofile", profile: p }]);
  assert.equal(s.metrics.server.thread_total_ms, 133092);
  assert.equal(s.metrics.server.tick_server_ms, 58240);
  assert.equal(s.metrics.server.entity_tick_ms, 39548);
  assert.equal(s.metrics.server.spore_pathfinding_self_ms, 5284);
  assert.equal(s.metrics.render.gpu_sync_wait_ms, 18620);
  assert.equal(s.metrics.render.compute_face_normal_ms, 8352);
  assert.equal(s.metrics.render.buffer_add_vertex_ms, 3736);
  assert.equal(s.metrics.render.entity_shader_self_ms, 12088);
});
