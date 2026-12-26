import path from "node:path";
import { dirExists, fileExists, isRecord, listDirSorted, runCommand } from "./lib/util.ts";
import type { KnownPatterns } from "./lib/rules.ts";

export interface MixinParticipant {
  jar: string;
  mod_id: string;
  disabled: boolean;
  mixin_config: string;
  mixin_class: string;
  handler: string;
  annotation: string;
  priority: number;
  explicit_require: number | null;
  effective_require: number;
  target_class: string;
  target_method: string;
  collision_selector: string;
}

export interface MixinCollision {
  collision_key: string;
  target_class: string;
  target_method: string;
  annotation: string;
  collision_selector: string;
  severity: "critical" | "shadowed";
  scope: "active" | "disabled_potential";
  summary: string;
  participants: MixinParticipant[];
}

export interface MixinInspectorSummary {
  mods: {
    enabled_jars: number;
    disabled_jars: number;
    jars_with_mixin_configs: number;
    disabled_jar_names: string[];
  };
  parsed: {
    mixin_configs: number;
    mixin_classes_inspected: number;
    handlers_total: number;
    handler_annotations: Record<string, number>;
    collision_keys_checked: number;
  };
  collisions: {
    active_count: number;
    disabled_potential_count: number;
    active: MixinCollision[];
    disabled_potential: MixinCollision[];
  };
  errors: string[];
}

interface ScanJar {
  jar_path: string;
  jar_name: string;
  disabled: boolean;
}

interface MixinConfigRaw {
  entry_name: string;
  package_name: string;
  default_require: number;
  mixin_entries: string[];
}

interface MixinClassContext {
  fqcn: string;
  config_entry: string;
  default_require: number;
}

interface AtSpec {
  value: string | null;
  target: string | null;
}

interface ParsedHandler {
  annotation: string;
  annotation_full: string;
  handler: string;
  is_static: boolean;
  method_targets: string[];
  at_specs: AtSpec[];
  constants: Record<string, string>[];
  explicit_require: number | null;
  priority: number;
}

interface ParsedClass {
  fqcn: string;
  mixin_targets: string[];
  mixin_priority: number | null;
  handlers: ParsedHandler[];
}

interface JarScanResult {
  jar: ScanJar;
  mod_id: string;
  entries: string[];
  configs_parsed: number;
  classes_inspected: number;
  handlers: Array<{ parsed: ParsedClass; ctx: MixinClassContext }>;
  errors: string[];
}

function leadingSpaces(line: string): number {
  let count = 0;
  for (const ch of line) {
    if (ch === " ") count += 1;
    else break;
  }
  return count;
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function extractQuotedStrings(text: string): string[] {
  const out: string[] = [];
  const re = /"(?:\\.|[^"\\])*"/g;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    out.push(unquote(match[0]));
    match = re.exec(text);
  }
  return out;
}

function extractIntField(block: string, key: string): number | null {
  const re = new RegExp(`(?:^|\\s)${key}\\s*=\\s*(-?\\d+)`);
  const match = re.exec(block);
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function findNestedAnnotationBlocks(text: string, needle: string): string[] {
  const out: string[] = [];
  let cursor = 0;
  for (;;) {
    const idx = text.indexOf(needle, cursor);
    if (idx < 0) break;
    let i = idx + needle.length;
    let depth = 1;
    let inQuote = false;
    const start = i;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (ch === undefined) break;
      if (inQuote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === '"') inQuote = false;
      } else if (ch === '"') {
        inQuote = true;
      } else if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
      }
      i += 1;
    }
    if (depth !== 0) break;
    out.push(text.slice(start, i - 1));
    cursor = i;
  }
  return out;
}

function parseKeyValueLines(inner: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of inner.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line.endsWith(",")) line = line.slice(0, -1).trim();
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[\w$]+$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.endsWith(",")) value = value.slice(0, -1).trim();
    out[key] = unquote(value);
  }
  return out;
}

function extractStringListValue(block: string, key: string): string[] {
  const re = new RegExp(`${key}\\s*=\\s*`);
  const match = re.exec(block);
  if (match === null) return [];
  let i = match.index + match[0].length;
  const first = block[i];
  if (first === undefined) return [];
  if (first === '"') {
    let j = i + 1;
    let inQuote = true;
    while (j < block.length && inQuote) {
      const ch = block[j];
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === '"') inQuote = false;
      j += 1;
    }
    return extractQuotedStrings(block.slice(i, j));
  }
  if (first !== "[") return [];
  let j = i + 1;
  let inQuote = false;
  while (j < block.length) {
    const ch = block[j];
    if (ch === undefined) break;
    if (inQuote) {
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === '"') inQuote = false;
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === "]") {
      break;
    }
    j += 1;
  }
  return extractQuotedStrings(block.slice(i + 1, j));
}

function extractMethodTargets(block: string): string[] {
  return extractStringListValue(block, "method");
}

function extractAtSpecs(block: string): AtSpec[] {
  const blocks = findNestedAnnotationBlocks(block, "@org.spongepowered.asm.mixin.injection.At(");
  const out: AtSpec[] = [];
  for (const inner of blocks) {
    const kv = parseKeyValueLines(inner);
    out.push({ value: kv.value ?? null, target: kv.target ?? null });
  }
  return out;
}

function extractConstants(block: string): Record<string, string>[] {
  const blocks = findNestedAnnotationBlocks(block, "@org.spongepowered.asm.mixin.injection.Constant(");
  return blocks.map((inner) => parseKeyValueLines(inner));
}

function parseMixinAnnotation(block: string): { targets: string[]; priority: number | null } {
  const targets: string[] = [];
  const classRe = /class (L[^;\s]+;)/g;
  let match: RegExpExecArray | null = classRe.exec(block);
  while (match !== null) {
    const descriptor = match[1] ?? "";
    if (descriptor.startsWith("L") && descriptor.endsWith(";")) {
      targets.push(descriptor.slice(1, -1).replace(/\//g, "."));
    }
    match = classRe.exec(block);
  }
  const stringTargets = extractStringListValue(block, "targets");
  for (const t of stringTargets) targets.push(t);
  return { targets: [...new Set(targets)], priority: extractIntField(block, "priority") };
}

function isMixinAnnotationName(name: string): boolean {
  return name.startsWith("org.spongepowered.asm.mixin.") || name.startsWith("com.llamalad7.mixinextras.");
}

function isHandlerAnnotationName(fullName: string, rules: KnownPatterns): boolean {
  return (
    fullName.startsWith(rules.mixin.injector_annotation_prefix) ||
    fullName.includes(".injector.") ||
    fullName.startsWith("com.llamalad7.mixinextras.injector.")
  );
}

function splitJavapClasses(stdout: string): string[][] {
  const lines = stdout.split(/\r?\n/);
  const sections: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (line.startsWith("Classfile ")) {
      if (current !== null) sections.push(current);
      current = [line];
    } else if (current !== null) {
      current.push(line);
    }
  }
  if (current !== null) sections.push(current);
  return sections;
}

function parseClassSection(lines: string[], rules: KnownPatterns): ParsedClass | null {
  let fqcn: string | null = null;
  for (const line of lines) {
    const match = /^  this_class: #\d+\s+\/\/ ([\w/$]+)/.exec(line);
    if (match?.[1] !== undefined) {
      fqcn = match[1].replace(/\//g, ".");
      break;
    }
  }
  if (fqcn === null) return null;

  let mixinTargets: string[] = [];
  let mixinPriority: number | null = null;
  const handlers: ParsedHandler[] = [];
  let currentMethod: string | null = null;
  let currentMethodStatic = false;
  let i = 1;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const methodMatch = /^  [^ \t].*?([\w$.]+)\([^()]*\)(?: throws [\w$.]+)?;\s*$/.exec(line);
    if (methodMatch !== null && methodMatch[1] !== undefined) {
      currentMethod = methodMatch[1];
      currentMethodStatic = false;
      // javap prints the access flags a few lines below the method header ("flags: (0x000a) ACC_PRIVATE, ACC_STATIC")
      for (let k = i + 1; k < lines.length && k <= i + 8; k += 1) {
        const probe = lines[k] ?? "";
        if (/^  [^ \t]/.test(probe)) break;
        const flagsMatch = /^\s+flags: \(0x[0-9a-f]+\)\s*(.*)$/.exec(probe);
        if (flagsMatch !== null) {
          currentMethodStatic = /\bACC_STATIC\b/.test(flagsMatch[1] ?? "");
          break;
        }
      }
      i += 1;
      continue;
    }
    const headerMatch = /^(\s*)Runtime(?:Visible|Invisible)Annotations:\s*$/.exec(line);
    if (headerMatch === null) {
      i += 1;
      continue;
    }
    const headerIndent = (headerMatch[1] ?? "").length;
    let j = i + 1;
    while (j < lines.length) {
      const innerLine = lines[j] ?? "";
      if (innerLine.trim() === "") break;
      const indent = leadingSpaces(innerLine);
      if (indent <= headerIndent) break;
      const annStart = /^(\s+)([\w.$]+)\($/.exec(innerLine);
      if (annStart !== null && annStart[1] !== undefined && annStart[2] !== undefined && isMixinAnnotationName(annStart[2])) {
        const annIndent = annStart[1].length;
        const annLines: string[] = [innerLine];
        j += 1;
        while (j < lines.length) {
          const l2 = lines[j] ?? "";
          annLines.push(l2);
          if (leadingSpaces(l2) === annIndent && l2.trim() === ")") {
            j += 1;
            break;
          }
          j += 1;
        }
        const fullName = annStart[2];
        const block = annLines.join("\n");
        if (headerIndent === 0) {
          if (fullName === "org.spongepowered.asm.mixin.Mixin") {
            const parsed = parseMixinAnnotation(block);
            mixinTargets = parsed.targets;
            mixinPriority = parsed.priority;
          }
        } else if (currentMethod !== null) {
          const shortName = fullName.split(".").pop() ?? fullName;
          if (isHandlerAnnotationName(fullName, rules)) {
            const explicitRequire = extractIntField(block, "require");
            const explicitPriority = extractIntField(block, "priority");
            handlers.push({
              annotation: shortName,
              annotation_full: fullName,
              handler: currentMethod,
              is_static: currentMethodStatic,
              method_targets: extractMethodTargets(block),
              at_specs: extractAtSpecs(block),
              constants: extractConstants(block),
              explicit_require: explicitRequire,
              priority: explicitPriority ?? mixinPriority ?? rules.mixin.default_priority,
            });
          }
        }
        continue;
      }
      j += 1;
    }
    i = j;
  }

  return { fqcn, mixin_targets: mixinTargets, mixin_priority: mixinPriority, handlers };
}

async function readZipEntry(jarPath: string, entry: string): Promise<string | null> {
  const res = await runCommand("unzip", ["-p", jarPath, entry], { maxBuffer: 16 * 1024 * 1024 });
  if (!res.ok) return null;
  return res.stdout;
}

async function findModId(jar: ScanJar, entries: string[]): Promise<string | null> {
  for (const metadata of ["META-INF/neoforge.mods.toml", "META-INF/mods.toml"]) {
    if (!entries.includes(metadata)) continue;
    const text = await readZipEntry(jar.jar_path, metadata);
    if (text === null) continue;
    const match = /^\s*modId\s*=\s*"([^"]+)"/m.exec(text);
    if (match?.[1] !== undefined) return match[1];
  }
  if (entries.includes("fabric.mod.json")) {
    const text = await readZipEntry(jar.jar_path, "fabric.mod.json");
    if (text !== null) {
      try {
        const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
        if (isRecord(parsed) && typeof parsed.id === "string") return parsed.id;
      } catch {
        // ignore malformed fabric.mod.json; fall back to filename-derived id
      }
    }
  }
  return null;
}

function fallbackModId(jarName: string): string {
  return jarName
    .replace(/\.jar\.disabled$/, "")
    .replace(/\.jar$/, "")
    .replace(/[-_]\d[\w.+]*$/, "");
}

function parseMixinConfigJson(text: string, entryName: string, defaultRequireFallback: number): MixinConfigRaw | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const pkg = typeof parsed.package === "string" ? parsed.package : "";
  const entries: string[] = [];
  for (const key of ["mixins", "client", "server"]) {
    const list = parsed[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string") entries.push(item);
    }
  }
  let defaultRequire = defaultRequireFallback;
  if (isRecord(parsed.injectors) && typeof parsed.injectors.defaultRequire === "number") {
    defaultRequire = parsed.injectors.defaultRequire;
  }
  return {
    entry_name: entryName,
    package_name: pkg,
    default_require: defaultRequire,
    mixin_entries: entries,
  };
}

function canonicalConstantSelector(constant: Record<string, string>): string {
  const keys = Object.keys(constant).sort();
  const parts: string[] = [];
  for (const key of keys) {
    let value = constant[key] ?? "";
    if (/(?:float|double|int|long)Value$/.test(key)) {
      const numeric = Number(value.replace(/[fFdDlL]$/, ""));
      if (Number.isFinite(numeric)) value = String(numeric);
    }
    parts.push(`${key}=${value}`);
  }
  return parts.join(",");
}

function isConstructorHeadHandler(handler: ParsedHandler): boolean {
  const targetsConstructor = handler.method_targets.some((spec) => methodNameFromSpec(spec) === "<init>");
  const atHead = handler.at_specs.some((at) => at.value !== null && at.value.toUpperCase() === "HEAD");
  return targetsConstructor && atHead;
}

function methodNameFromSpec(spec: string): string {
  const paren = spec.indexOf("(");
  const head = paren >= 0 ? spec.slice(0, paren) : spec;
  const dot = head.lastIndexOf(".");
  return (dot >= 0 ? head.slice(dot + 1) : head).trim();
}

function shortModLabel(participant: MixinParticipant): string {
  return `${participant.mod_id} (${participant.handler})`;
}

function buildSummary(group: MixinParticipant[]): string {
  const sorted = [...group].sort((a, b) => b.priority - a.priority);
  const topPriority = sorted[0]?.priority ?? 0;
  const required = sorted.filter((p) => p.effective_require >= 1);
  const equalTop = sorted.filter((p) => p.priority === topPriority);
  const labels = sorted.map((p) => `${shortModLabel(p)} priority=${p.priority} require=${p.effective_require}`).join("; ");
  if (required.length === 0) {
    return `All ${sorted.length} handlers set require=0; Mixin will log a conflict warning and skip the later one. ${labels}`;
  }
  if (equalTop.length > 1 || required.some((r) => r.priority < topPriority)) {
    const requiredLabels = required.map(shortModLabel).join(", ");
    return `Collision can abort startup: required injector(s) ${requiredLabels} may be skipped. ${labels}`;
  }
  return `One required handler has strictly highest priority; other require=0 handlers are skipped harmlessly. ${labels}`;
}

function computeSeverity(group: MixinParticipant[]): "critical" | "shadowed" {
  const maxPriority = Math.max(...group.map((p) => p.priority));
  const top = group.filter((p) => p.priority === maxPriority);
  const required = group.filter((p) => p.effective_require >= 1);
  if (required.length === 0) return "shadowed";
  if (required.length > 1) return "critical";
  const sole = required[0];
  if (sole === undefined) return "shadowed";
  if (top.length === 1 && top[0] === sole) return "shadowed";
  return "critical";
}

async function scanJar(jar: ScanJar, rules: KnownPatterns): Promise<JarScanResult> {
  const result: JarScanResult = {
    jar,
    mod_id: fallbackModId(jar.jar_name),
    entries: [],
    configs_parsed: 0,
    classes_inspected: 0,
    handlers: [],
    errors: [],
  };

  const listing = await runCommand("zipinfo", ["-1", jar.jar_path]);
  if (!listing.ok) {
    result.errors.push(`zipinfo failed for ${jar.jar_name}: ${listing.error ?? listing.stderr.trim()}`);
    return result;
  }
  const entries = listing.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort();
  result.entries = entries;

  const configEntries = entries.filter((entry) => entry.endsWith(".mixins.json"));
  if (configEntries.length === 0) return result;

  const modId = await findModId(jar, entries);
  if (modId !== null) result.mod_id = modId;

  const classContexts = new Map<string, MixinClassContext>();
  const configsParsed = new Set<string>();
  for (const configEntry of configEntries) {
    const text = await readZipEntry(jar.jar_path, configEntry);
    if (text === null) {
      result.errors.push(`could not read ${configEntry} from ${jar.jar_name}`);
      continue;
    }
    const cfg = parseMixinConfigJson(text, configEntry, rules.mixin.default_require);
    if (cfg === null) {
      result.errors.push(`could not parse ${configEntry} from ${jar.jar_name}`);
      continue;
    }
    configsParsed.add(configEntry);
    for (const shortName of cfg.mixin_entries) {
      const fqcn = cfg.package_name.length > 0 ? `${cfg.package_name}.${shortName}` : shortName;
      const classEntry = `${fqcn.replace(/\./g, "/")}.class`;
      if (!entries.includes(classEntry)) continue;
      if (!classContexts.has(fqcn)) {
        classContexts.set(fqcn, {
          fqcn,
          config_entry: cfg.entry_name,
          default_require: cfg.default_require,
        });
      }
    }
  }
  result.configs_parsed = configsParsed.size;

  const fqcns = [...classContexts.keys()].sort();
  if (fqcns.length === 0) return result;

  const javap = await runCommand("javap", ["-v", "-p", "-classpath", jar.jar_path, ...fqcns], {
    maxBuffer: 512 * 1024 * 1024,
  });
  if (!javap.ok && javap.stdout.trim().length === 0) {
    result.errors.push(
      `javap failed for ${jar.jar_name}: ${javap.error ?? ""} ${javap.stderr.split(/\r?\n/)[0] ?? ""}`.trim(),
    );
    return result;
  }

  for (const section of splitJavapClasses(javap.stdout)) {
    const parsed = parseClassSection(section, rules);
    if (parsed === null) continue;
    const ctx = classContexts.get(parsed.fqcn);
    if (ctx === undefined) continue;
    result.classes_inspected += 1;
    result.handlers.push({ parsed, ctx });
  }
  return result;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers: Promise<void>[] = [];
  for (let w = 0; w < workerCount; w += 1) {
    workers.push(
      (async () => {
        for (;;) {
          const index = next;
          next += 1;
          if (index >= items.length) return;
          const item = items[index];
          if (item === undefined) return;
          results[index] = await fn(item);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return results;
}

export async function auditMixins(instanceDir: string, rules: KnownPatterns): Promise<MixinInspectorSummary> {
  const modsDir = path.join(instanceDir, "mods");
  const errors: string[] = [];
  if (!dirExists(modsDir)) {
    return {
      mods: { enabled_jars: 0, disabled_jars: 0, jars_with_mixin_configs: 0, disabled_jar_names: [] },
      parsed: { mixin_configs: 0, mixin_classes_inspected: 0, handlers_total: 0, handler_annotations: {}, collision_keys_checked: 0 },
      collisions: { active_count: 0, disabled_potential_count: 0, active: [], disabled_potential: [] },
      errors: ["mods directory not found"],
    };
  }

  const names = listDirSorted(modsDir);
  const jars: ScanJar[] = [];
  for (const name of names) {
    const full = path.join(modsDir, name);
    if (!fileExists(full)) continue;
    if (name.endsWith(".jar")) {
      jars.push({ jar_path: full, jar_name: name, disabled: false });
    } else if (name.endsWith(".jar.disabled")) {
      jars.push({ jar_path: full, jar_name: name, disabled: true });
    }
  }

  const enabledCount = jars.filter((j) => !j.disabled).length;
  const disabledNames = jars.filter((j) => j.disabled).map((j) => j.jar_name).sort();

  const scans = await mapPool(jars, 4, async (jar) => {
    try {
      return await scanJar(jar, rules);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed: JarScanResult = {
        jar,
        mod_id: fallbackModId(jar.jar_name),
        entries: [],
        configs_parsed: 0,
        classes_inspected: 0,
        handlers: [],
        errors: [`scan failed for ${jar.jar_name}: ${message}`],
      };
      return failed;
    }
  });

  const handlerAnnotationCounts: Record<string, number> = {};
  const collisionMap = new Map<string, MixinParticipant[]>();
  let configsParsed = 0;
  let classesInspected = 0;
  let handlersTotal = 0;
  let jarsWithConfigs = 0;

  for (const scan of scans) {
    for (const err of scan.errors) errors.push(err);
    configsParsed += scan.configs_parsed;
    classesInspected += scan.classes_inspected;
    if (scan.configs_parsed > 0) jarsWithConfigs += 1;

    for (const item of scan.handlers) {
      const { parsed, ctx } = item;
      for (const handler of parsed.handlers) {
        handlersTotal += 1;
        handlerAnnotationCounts[handler.annotation] = (handlerAnnotationCounts[handler.annotation] ?? 0) + 1;
        // Mixin rejects any injector whose target lands before the super()/this() delegate call in a
        // constructor when the handler is not static: "handler before super() invocation must be
        // static" (Injector.checkTargetForNode). At HEAD of <init> that is always the case. A
        // non-static handler here throws InvalidInjectionException when the target class is loaded,
        // which surfaces as a MixinTransformerError / "Ticking entity" crash in game.
        if (!handler.is_static && isConstructorHeadHandler(handler)) {
          errors.push(
            `invalid handler: ${parsed.fqcn}#${handler.handler} (@${handler.annotation}) targets <init> at HEAD but is not static; Mixin throws InvalidInjectionException ("handler before super() invocation must be static") at class load`,
          );
        }
        if (!rules.mixin.collision_annotations.includes(handler.annotation)) continue;
        if (parsed.mixin_targets.length === 0) continue;

        const effectiveRequire =
          handler.explicit_require !== null && handler.explicit_require >= 0
            ? handler.explicit_require
            : ctx.default_require;

        const methodTargets = handler.method_targets.map(methodNameFromSpec).filter((m) => m.length > 0);
        if (methodTargets.length === 0) continue;

        for (const targetClass of parsed.mixin_targets) {
          for (const methodName of methodTargets) {
            if (handler.annotation === "ModifyConstant") {
              for (const constant of handler.constants) {
                const selector = canonicalConstantSelector(constant);
                if (selector.length === 0) continue;
                const key = `ModifyConstant|${targetClass}|${methodName}|${selector}`;
                const participant: MixinParticipant = {
                  jar: scan.jar.jar_name,
                  mod_id: scan.mod_id,
                  disabled: scan.jar.disabled,
                  mixin_config: ctx.config_entry,
                  mixin_class: parsed.fqcn,
                  handler: handler.handler,
                  annotation: handler.annotation,
                  priority: handler.priority,
                  explicit_require: handler.explicit_require,
                  effective_require: effectiveRequire,
                  target_class: targetClass,
                  target_method: methodName,
                  collision_selector: selector,
                };
                const list = collisionMap.get(key) ?? [];
                if (!list.some((p) => p.jar === participant.jar && p.handler === participant.handler && p.mixin_class === participant.mixin_class)) {
                  list.push(participant);
                }
                collisionMap.set(key, list);
              }
            } else if (handler.annotation === "Redirect") {
              for (const at of handler.at_specs) {
                if (at.value === null && at.target === null) continue;
                const selector = `at(${at.value ?? "*"}) ${at.target ?? "*"}`;
                const key = `Redirect|${targetClass}|${methodName}|${selector}`;
                const participant: MixinParticipant = {
                  jar: scan.jar.jar_name,
                  mod_id: scan.mod_id,
                  disabled: scan.jar.disabled,
                  mixin_config: ctx.config_entry,
                  mixin_class: parsed.fqcn,
                  handler: handler.handler,
                  annotation: handler.annotation,
                  priority: handler.priority,
                  explicit_require: handler.explicit_require,
                  effective_require: effectiveRequire,
                  target_class: targetClass,
                  target_method: methodName,
                  collision_selector: selector,
                };
                const list = collisionMap.get(key) ?? [];
                if (!list.some((p) => p.jar === participant.jar && p.handler === participant.handler && p.mixin_class === participant.mixin_class)) {
                  list.push(participant);
                }
                collisionMap.set(key, list);
              }
            }
          }
        }
      }
    }
  }

  const active: MixinCollision[] = [];
  const disabledPotential: MixinCollision[] = [];
  let collisionKeysChecked = 0;

  for (const [key, group] of collisionMap) {
    collisionKeysChecked += 1;
    if (group.length < 2) continue;
    const distinctJars = new Set(group.map((p) => p.jar));
    if (distinctJars.size < 2) continue;
    const sortedParticipants = [...group].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (b.effective_require !== a.effective_require) return b.effective_require - a.effective_require;
      if (a.jar !== b.jar) return a.jar < b.jar ? -1 : 1;
      return a.handler < b.handler ? -1 : a.handler > b.handler ? 1 : 0;
    });
    const anyDisabled = sortedParticipants.some((p) => p.disabled);
    const scope: MixinCollision["scope"] = anyDisabled ? "disabled_potential" : "active";
    const severity = computeSeverity(sortedParticipants);
    const first = sortedParticipants[0];
    if (first === undefined) continue;
    const collision: MixinCollision = {
      collision_key: key,
      target_class: first.target_class,
      target_method: first.target_method,
      annotation: first.annotation,
      collision_selector: first.collision_selector,
      severity,
      scope,
      summary: buildSummary(sortedParticipants),
      participants: sortedParticipants,
    };
    if (scope === "active") active.push(collision);
    else disabledPotential.push(collision);
  }

  const collisionSort = (a: MixinCollision, b: MixinCollision): number => {
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    return a.collision_key < b.collision_key ? -1 : a.collision_key > b.collision_key ? 1 : 0;
  };
  active.sort(collisionSort);
  disabledPotential.sort(collisionSort);

  const sortedAnnotationCounts: Record<string, number> = {};
  for (const key of Object.keys(handlerAnnotationCounts).sort()) {
    sortedAnnotationCounts[key] = handlerAnnotationCounts[key] ?? 0;
  }

  return {
    mods: {
      enabled_jars: enabledCount,
      disabled_jars: jars.length - enabledCount,
      jars_with_mixin_configs: jarsWithConfigs,
      disabled_jar_names: disabledNames,
    },
    parsed: {
      mixin_configs: configsParsed,
      mixin_classes_inspected: classesInspected,
      handlers_total: handlersTotal,
      handler_annotations: sortedAnnotationCounts,
      collision_keys_checked: collisionKeysChecked,
    },
    collisions: {
      active_count: active.length,
      disabled_potential_count: disabledPotential.length,
      active,
      disabled_potential: disabledPotential,
    },
    errors: errors.sort(),
  };
}
