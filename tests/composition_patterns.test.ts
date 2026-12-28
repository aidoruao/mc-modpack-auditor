import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeSparkProfile, summarizeSparkProfiles } from "../src/lib/spark_proto.ts";
import { parseRulesJson } from "../src/lib/rules.ts";
import { countJavapInvocations, splitJavapClassSections } from "../src/6_shader_auditor.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

// ---------------------------------------------------------------------------
// Minimal protobuf encoder (same shape as tests/spark_proto.test.ts)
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

function encodeNode(className: string, methodName: string, times: number[], refs: number[]): Buffer {
  return Buffer.concat([
    fieldString(3, className),
    fieldString(4, methodName),
    packedDoubles(8, times),
    packedVarints(9, refs),
  ]);
}

function encodeThread(name: string, nodes: Buffer[], roots: number[]): Buffer {
  const parts: Buffer[] = [fieldString(1, name)];
  for (const node of nodes) parts.push(fieldBytes(3, node));
  parts.push(packedVarints(5, roots));
  return Buffer.concat(parts);
}

function syntheticProfileWithSuspectNodes(): Buffer {
  const nodes = [
    // 0: WinNTFileSystem#getBooleanAttributes0 (self 12, total 12)
    encodeNode("java.io.WinNTFileSystem", "getBooleanAttributes0", [12], []),
    // 1: ServerChunkCache#getChunkBlocking (total 40, self 30) -> 0
    encodeNode("net.minecraft.server.level.ServerChunkCache", "getChunkBlocking", [40], [0]),
    // 2: tickServer (total 60, self 20) -> 1
    encodeNode("net.minecraft.server.MinecraftServer", "tickServer", [60], [1]),
  ];
  const thread = encodeThread("Server thread", nodes, [2]);
  const metadata = Buffer.concat([
    fieldVarint(1, 1700000000000),
    fieldVarint(2, 4000),
    fieldVarint(3, 1700000060000),
    fieldVarint(4, 20),
  ]);
  const timeWindow = Buffer.concat([fieldVarint(1, 1700000000000), fieldVarint(2, 1700000010000)]);
  return Buffer.concat([fieldBytes(1, metadata), fieldBytes(2, thread), fieldBytes(3, timeWindow), fieldBytes(6, timeWindow)]);
}

test("rules/known_patterns.json carries the composition-pattern suspects with remediation text", () => {
  const rules = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));
  const byId = new Map(rules.profiler.suspects.map((s) => [s.id, s]));
  for (const id of [
    "render_thread_filesystem_stat",
    "chunk_border_get_chunk_blocking",
    "fluid_tick_burst",
    "screen_extractor_re_extract",
  ]) {
    const suspect = byId.get(id);
    assert.ok(suspect, `missing suspect ${id}`);
    assert.ok(suspect.patterns.length > 0);
    assert.ok((suspect.remediation ?? "").length > 20, `missing remediation for ${id}`);
  }
  assert.ok(byId.get("render_thread_filesystem_stat")?.patterns.includes("WinNTFileSystem#getBooleanAttributes0"));
  assert.ok(byId.get("chunk_border_get_chunk_blocking")?.patterns.includes("getChunkBlocking"));
  assert.ok(byId.get("fluid_tick_burst")?.patterns.includes("FlowingFluid#tick"));
  assert.ok(byId.get("screen_extractor_re_extract")?.patterns.includes("extractIsolatedScreen"));
});

test("native .sparkprofile suspects match thread nodes and carry matches/total/remediation", () => {
  const profile = decodeSparkProfile(syntheticProfileWithSuspectNodes());
  const rules = parseRulesJson(readFileSync(path.join(REPO, "rules", "known_patterns.json"), "utf8"));
  const summary = summarizeSparkProfiles([{ file: "synthetic.sparkprofile", profile }], rules.profiler.suspects);
  const ids = summary.suspect_findings.map((f) => f.suspect_id).sort();
  assert.deepEqual(ids, ["chunk_border_get_chunk_blocking", "render_thread_filesystem_stat"]);
  const fs = summary.suspect_findings.find((f) => f.suspect_id === "render_thread_filesystem_stat");
  assert.ok(fs);
  assert.equal(fs.matches, 1);
  assert.equal(fs.total_ms, 12);
  assert.equal(fs.top_nodes[0]?.node, "java.io.WinNTFileSystem#getBooleanAttributes0");
  assert.ok((fs.remediation ?? "").length > 20);
  const chunk = summary.suspect_findings.find((f) => f.suspect_id === "chunk_border_get_chunk_blocking");
  assert.ok(chunk);
  assert.equal(chunk.total_ms, 40);
});

test("without suspect patterns the summary reports no suspect findings", () => {
  const profile = decodeSparkProfile(syntheticProfileWithSuspectNodes());
  const summary = summarizeSparkProfiles([{ file: "synthetic.sparkprofile", profile }]);
  assert.deepEqual(summary.suspect_findings, []);
});

test("countJavapInvocations counts call sites per method name; splitJavapClassSections splits classes", () => {
  const javap = [
    'Compiled from "Bar.java"',
    "public class foo.Bar {",
    "  public void run();",
    "    Code:",
    "       0: aload_0",
    "       1: invokevirtual #154                // Method net/minecraft/server/level/ServerLevel.hasChunk:(II)Z",
    "       4: invokevirtual #155                // Method net/minecraft/world/level/Level.setBlock:(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/state/BlockState;I)Z",
    "       7: invokevirtual #156                // Method net/minecraft/server/level/ServerLevel.hasChunk:(II)Z",
    "}",
    "public class foo.Baz {",
    "  public void run();",
    "    Code:",
    "       0: invokevirtual #1                 // Method foo.Bar.hasChunkHelper:()V",
    "}",
  ].join("\n");
  assert.equal(countJavapInvocations(javap, "hasChunk"), 2);
  assert.equal(countJavapInvocations(javap, "setBlock"), 1);
  // "hasChunk" (2 above) does not count hasChunkHelper; the helper is its own method name (1).
  assert.equal(countJavapInvocations(javap, "hasChunkHelper"), 1);
  const sections = splitJavapClassSections(javap);
  assert.deepEqual(
    sections.map((s) => s.className),
    ["foo.Bar", "foo.Baz"],
  );
  assert.equal(countJavapInvocations(sections[0]?.body ?? "", "setBlock"), 1);
  assert.equal(countJavapInvocations(sections[0]?.body ?? "", "hasChunk"), 2);
});
