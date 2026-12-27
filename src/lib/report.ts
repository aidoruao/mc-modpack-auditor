import type { LogSanitizerSummary } from "../1_log_sanitizer.ts";
import type { MixinInspectorSummary } from "../2_mixin_inspector.ts";
import type { ThreadForensicsSummary } from "../3_thread_forensics.ts";
import type { SparkAuditorSummary } from "../4_spark_auditor.ts";
import type { ForensicsReport } from "../5_forensics_auditor.ts";
import type { ShaderReport } from "../6_shader_auditor.ts";
import type { GlTraceReport } from "../7_gl_trace_auditor.ts";
import type { WorldLegitimacyReport } from "../8_world_legitimacy_auditor.ts";

export interface AuditReport {
  schema_version: string;
  tool: {
    name: string;
    version: string;
  };
  instance: {
    name: string;
    path: string;
  };
  summary: {
    critical_findings: string[];
    warnings: string[];
  };
  log_sanitizer: LogSanitizerSummary;
  mixin_inspector: MixinInspectorSummary;
  thread_forensics: ThreadForensicsSummary;
  spark_auditor: SparkAuditorSummary;
  forensics: ForensicsReport;
  shader_pipeline: ShaderReport;
  gl_trace: GlTraceReport;
  world_legitimacy: WorldLegitimacyReport;
}
