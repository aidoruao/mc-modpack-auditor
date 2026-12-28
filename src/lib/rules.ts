import { readTextFileOrNull } from "./util.ts";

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

/** Local overlay shape (local/patterns.json): only the arrays a cloner wants to extend. */
export interface RulesOverlay {
  log_spam?: LogSpamRule[];
  jvm?: { required_pairs?: string[][] };
  profiler?: { suspects?: ProfilerSuspect[] };
}

function mergeById<T extends { id: string }>(base: T[], overlay: T[]): T[] {
  // No overlay entries: keep the base array untouched (byte-identical to rules/known_patterns.json).
  if (overlay.length === 0) return base;
  const byId = new Map<string, T>();
  for (const item of base) byId.set(item.id, item);
  for (const item of overlay) byId.set(item.id, item); // local id overrides the base entry
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function parseRulesOverlay(value: unknown): RulesOverlay {
  const root = requireRecord(value, "local/patterns.json");
  const overlay: RulesOverlay = {};
  if (root.log_spam !== undefined) overlay.log_spam = parseLogSpam(root.log_spam);
  if (root.jvm !== undefined) {
    const jvmObj = requireRecord(root.jvm, "local.patterns.jvm");
    if (jvmObj.required_pairs !== undefined) {
      if (!Array.isArray(jvmObj.required_pairs)) throw new Error("local.patterns.jvm.required_pairs: expected an array");
      overlay.jvm = {
        required_pairs: jvmObj.required_pairs.map((pair, i) =>
          requireStringArray(pair, `local.patterns.jvm.required_pairs[${i}]`),
        ),
      };
    }
  }
  if (root.profiler !== undefined) {
    const profilerObj = requireRecord(root.profiler, "local.patterns.profiler");
    if (profilerObj.suspects !== undefined) overlay.profiler = { suspects: parseSuspects(profilerObj.suspects) };
  }
  return overlay;
}

/** Deterministic merge: local ids replace the base entry, new local entries appended in sorted order. */
export function mergeRules(base: KnownPatterns, overlay: RulesOverlay): KnownPatterns {
  const pairKeys = new Set(base.jvm.required_pairs.map((pair) => JSON.stringify(pair)));
  const extraPairs: string[][] = [];
  for (const pair of overlay.jvm?.required_pairs ?? []) {
    const key = JSON.stringify(pair);
    if (pairKeys.has(key)) continue;
    pairKeys.add(key);
    extraPairs.push(pair);
  }
  extraPairs.sort((a, b) => {
    const ka = JSON.stringify(a);
    const kb = JSON.stringify(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return {
    schema_version: base.schema_version,
    log_spam: mergeById(base.log_spam, overlay.log_spam ?? []),
    log_signals: base.log_signals,
    thread: base.thread,
    jvm: { required_pairs: [...base.jvm.required_pairs, ...extraPairs] },
    mixin: base.mixin,
    profiler: {
      search_dirs: base.profiler.search_dirs,
      filename_patterns: base.profiler.filename_patterns,
      suspects: mergeById(base.profiler.suspects, overlay.profiler?.suspects ?? []),
    },
  };
}

/** Load base rules and, when present, the local overlay file (default: local/patterns.json). */
export function loadRules(paths: { basePath: string; localPath?: string }): { rules: KnownPatterns; overlayApplied: boolean } {
  const baseText = readTextFileOrNull(paths.basePath);
  if (baseText === null) throw new Error(`rules file not found: ${paths.basePath}`);
  const base = parseRulesJson(baseText);
  if (paths.localPath === undefined) return { rules: base, overlayApplied: false };
  const overlayText = readTextFileOrNull(paths.localPath);
  if (overlayText === null) return { rules: base, overlayApplied: false };
  const cleaned = overlayText.charCodeAt(0) === 0xfeff ? overlayText.slice(1) : overlayText;
  const overlay = parseRulesOverlay(JSON.parse(cleaned));
  return { rules: mergeRules(base, overlay), overlayApplied: true };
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
