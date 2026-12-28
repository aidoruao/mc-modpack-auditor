export interface LogSpamRule {
  id: string;
  label: string;
  match: string;
}

export interface LogSignals {
  mixin_transformer_error: string;
  injection_error: string;
  no_class_def_found: string;
  exception_in_initializer: string;
  mixin_conflict: string;
  failed_create_mod_instance: string;
  failed_auto_subscribers: string;
  failed_mod_construction: string;
  cant_keep_up: string;
  spark_timeout: string;
  stopping_jei: string;
  logging_out: string;
  stopping_server: string;
  stopping_singleplayer: string;
  stopping_client: string;
}

export interface ThreadRules {
  server_thread: string;
  render_thread: string;
}

export interface JvmRules {
  required_pairs: string[][];
}

export interface MixinRules {
  collision_annotations: string[];
  injector_annotation_prefix: string;
  default_require: number;
  default_priority: number;
}

export interface ProfilerSuspect {
  id: string;
  label: string;
  patterns: string[];
  /** Constructive, non-judgmental engineering guidance for authors (optional). */
  remediation?: string;
}

export interface ProfilerRules {
  search_dirs: string[];
  filename_patterns: string[];
  suspects: ProfilerSuspect[];
}

export interface KnownPatterns {
  schema_version: number;
  log_spam: LogSpamRule[];
  log_signals: LogSignals;
  thread: ThreadRules;
  jvm: JvmRules;
  mixin: MixinRules;
  profiler: ProfilerRules;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, context: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${context}: expected an object`);
  return value;
}

function requireString(obj: Record<string, unknown>, key: string, context: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${context}.${key}: expected a non-empty string`);
  }
  return value;
}

function requireNumber(obj: Record<string, unknown>, key: string, context: string): number {
  const value = obj[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${context}.${key}: expected a finite number`);
  }
  return value;
}

function requireStringArray(value: unknown, context: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${context}: expected an array of strings`);
  const out: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== "string") throw new Error(`${context}[${i}]: expected a string`);
    out.push(item);
  }
  return out;
}

function parseLogSpam(value: unknown): LogSpamRule[] {
  if (!Array.isArray(value)) throw new Error("rules.log_spam: expected an array");
  return value.map((item, i) => {
    const obj = requireRecord(item, `rules.log_spam[${i}]`);
    return {
      id: requireString(obj, "id", `rules.log_spam[${i}]`),
      label: requireString(obj, "label", `rules.log_spam[${i}]`),
      match: requireString(obj, "match", `rules.log_spam[${i}]`),
    };
  });
}

function parseSignals(value: unknown): LogSignals {
  const obj = requireRecord(value, "rules.log_signals");
  const context = "rules.log_signals";
  return {
    mixin_transformer_error: requireString(obj, "mixin_transformer_error", context),
    injection_error: requireString(obj, "injection_error", context),
    no_class_def_found: requireString(obj, "no_class_def_found", context),
    exception_in_initializer: requireString(obj, "exception_in_initializer", context),
    mixin_conflict: requireString(obj, "mixin_conflict", context),
    failed_create_mod_instance: requireString(obj, "failed_create_mod_instance", context),
    failed_auto_subscribers: requireString(obj, "failed_auto_subscribers", context),
    failed_mod_construction: requireString(obj, "failed_mod_construction", context),
    cant_keep_up: requireString(obj, "cant_keep_up", context),
    spark_timeout: requireString(obj, "spark_timeout", context),
    stopping_jei: requireString(obj, "stopping_jei", context),
    logging_out: requireString(obj, "logging_out", context),
    stopping_server: requireString(obj, "stopping_server", context),
    stopping_singleplayer: requireString(obj, "stopping_singleplayer", context),
    stopping_client: requireString(obj, "stopping_client", context),
  };
}

function parseSuspects(value: unknown): ProfilerSuspect[] {
  if (!Array.isArray(value)) throw new Error("rules.profiler.suspects: expected an array");
  return value.map((item, i) => {
    const obj = requireRecord(item, `rules.profiler.suspects[${i}]`);
    const remediation = obj.remediation === undefined ? undefined : requireString(obj, "remediation", `rules.profiler.suspects[${i}]`);
    return {
      id: requireString(obj, "id", `rules.profiler.suspects[${i}]`),
      label: requireString(obj, "label", `rules.profiler.suspects[${i}]`),
      patterns: requireStringArray(obj.patterns, `rules.profiler.suspects[${i}].patterns`),
      ...(remediation === undefined ? {} : { remediation }),
    };
  });
}

export function parseKnownPatterns(value: unknown): KnownPatterns {
  const root = requireRecord(value, "rules");
  if (typeof root.schema_version !== "number") throw new Error("rules.schema_version: expected a number");

  const signals = parseSignals(root.log_signals);

  const threadObj = requireRecord(root.thread, "rules.thread");
  const thread: ThreadRules = {
    server_thread: requireString(threadObj, "server_thread", "rules.thread"),
    render_thread: requireString(threadObj, "render_thread", "rules.thread"),
  };

  const jvmObj = requireRecord(root.jvm, "rules.jvm");
  if (!Array.isArray(jvmObj.required_pairs)) throw new Error("rules.jvm.required_pairs: expected an array");
  const requiredPairs: string[][] = jvmObj.required_pairs.map((pair, i) =>
    requireStringArray(pair, `rules.jvm.required_pairs[${i}]`),
  );

  const mixinObj = requireRecord(root.mixin, "rules.mixin");
  const mixin: MixinRules = {
    collision_annotations: requireStringArray(mixinObj.collision_annotations, "rules.mixin.collision_annotations"),
    injector_annotation_prefix: requireString(mixinObj, "injector_annotation_prefix", "rules.mixin"),
    default_require: requireNumber(mixinObj, "default_require", "rules.mixin"),
    default_priority: requireNumber(mixinObj, "default_priority", "rules.mixin"),
  };

  const profilerObj = requireRecord(root.profiler, "rules.profiler");
  const profiler: ProfilerRules = {
    search_dirs: requireStringArray(profilerObj.search_dirs, "rules.profiler.search_dirs"),
    filename_patterns: requireStringArray(profilerObj.filename_patterns, "rules.profiler.filename_patterns"),
    suspects: parseSuspects(profilerObj.suspects),
  };

  return {
    schema_version: root.schema_version,
    log_spam: parseLogSpam(root.log_spam),
    log_signals: signals,
    thread,
    jvm: { required_pairs: requiredPairs },
    mixin,
    profiler,
  };
}

export function parseRulesJson(text: string): KnownPatterns {
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`rules JSON parse error: ${message}`);
  }
  return parseKnownPatterns(parsed);
}
