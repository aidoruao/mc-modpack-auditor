import { test } from "node:test";
import assert from "node:assert/strict";
import { auditGlTrace } from "../src/7_gl_trace_auditor.ts";

const TRACE = {
  event: "GL_ERROR_TRACE",
  id: 1282,
  severity: 37190,
  message: "GL_INVALID_OPERATION error generated. Depth formats do not match.",
  caller_mod: "kubejs",
  caller_class: "dev.latvian.mods.kubejs.client.highlight.HighlightRenderer$ShaderChain",
  caller_method: "clearDepth",
  caller_line: 101,
  stack: ["dev.latvian.mods.kubejs.client.highlight.HighlightRenderer$ShaderChain#clearDepth(101)"],
  recent_fbo_mutations: [
    {
      seq: 1,
      event: "enable_stencil",
      fbo_id: 12,
      width: 1536,
      height: 793,
      stencil_enabled: true,
      depth_format: 36013,
      caller_mod: "anthology",
      caller_class: "x",
      caller_method: "y",
      caller_line: 1,
    },
  ],
};

function line(ts: string, payload: unknown): string {
  return `[${ts}] [Render thread/INFO] [GL Forensics/]: [GL_FORENSICS] ${JSON.stringify(payload)}\n`;
}

test("stage 7 groups traces by (id, message, caller_mod) and pairs mutators", () => {
  const text =
    line("25Dec2026 13:09:23.987", TRACE) +
    line("25Dec2026 13:10:02.100", TRACE) +
    line("25Dec2026 13:10:03.000", { ...TRACE, caller_mod: "diegesis", caller_class: "d", caller_method: "m", recent_fbo_mutations: [] }) +
    "[25Dec2026 13:10:04.000] [Render thread/INFO] [GL Forensics/]: [GL_FORENSICS] {not json\n" +
    line("25Dec2026 13:10:05.000", { event: "INIT", version: 1 });
  const report = auditGlTrace("/nonexistent-instance", { include_archived: false, latest_log_text: text });
  assert.equal(report.lines_with_prefix, 5);
  assert.equal(report.parsed_records, 3);
  assert.equal(report.malformed_lines, 1);
  assert.equal(report.non_error_records, 1);
  assert.equal(report.traces.length, 2);
  const [first, second] = report.traces;
  assert.ok(first !== undefined && second !== undefined);
  assert.equal(first.caller_mod, "kubejs");
  assert.equal(first.occurrences, 2);
  assert.equal(first.first_timestamp, "25Dec2026 13:09:23.987");
  assert.equal(first.last_timestamp, "25Dec2026 13:10:02.100");
  assert.deepEqual(first.mutator_mods, ["anthology"]);
  assert.equal(second.caller_mod, "diegesis");
  assert.equal(second.occurrences, 1);
  assert.deepEqual(second.mutator_mods, []);
  assert.deepEqual(report.by_caller_mod, { diegesis: 1, kubejs: 2 });
  assert.deepEqual(report.by_mutator_mod, { anthology: 2 });
});

test("separators inside the message do not merge distinct groups", () => {
  const a = line("25Dec2026 13:09:23.987", { ...TRACE, id: 1, message: "a|b", caller_mod: "c" });
  const b = line("25Dec2026 13:09:24.000", { ...TRACE, id: 1, message: "a", caller_mod: "b|c" });
  const report = auditGlTrace("/nonexistent-instance", { include_archived: false, latest_log_text: a + b });
  assert.equal(report.traces.length, 2);
});

test("no records -> note about the companion mod, not an error", () => {
  const report = auditGlTrace("/nonexistent-instance", { include_archived: false, latest_log_text: "plain log line\n" });
  assert.equal(report.parsed_records, 0);
  assert.equal(report.traces.length, 0);
  assert.ok(report.notes.some((n) => n.includes("No [GL_FORENSICS] records")));
});

test("missing latest.log yields a note, not a throw", () => {
  const report = auditGlTrace("/nonexistent-instance", { include_archived: false, latest_log_text: null });
  assert.equal(report.sources[0]?.exists, false);
  assert.ok(report.notes.some((n) => n.includes("logs/latest.log not found")));
});
