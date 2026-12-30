import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Pre-launch gate for Mixin target resolution (added after the v2.0.0 startup crash:
 * CelestechCampoEstelarMixin's lambda$dibujar$1 descriptor was missing two F's, so
 * @Redirect validation threw at mod construction and broke the FML mod state).
 *
 * Every method selector in every class of the built frame-budget-compat jar is resolved
 * against the real runtime jars (libraries + instance mods) with javap. It also checks
 * @Shadow fields are declared on the target class, @Accessor fields exist, and every
 * @At(target=...) invoke/field reference exists on the referenced owner.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const JAR = path.join(REPO, "fixes-and-resolutions", "patches", "frame-budget-compat", "build", "frame-budget-compat-1.0.0.jar");
const LIBS = process.env.MC_LIBRARIES ?? "/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries";
const MODS = process.env.MC_MODS ?? "/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26/mods";

function run(cmd: string, args: string[], input?: string): { status: number | null; out: string; err: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** internal class name -> jar path, one scan over the same jars the game loads. */
function fullIndex(): Map<string, string> {
  const jars: string[] = [
    path.join(LIBS, "net/neoforged/neoforge/21.1.268/neoforge-21.1.268-client.jar"),
    path.join(LIBS, "net/neoforged/neoforge/21.1.268/neoforge-21.1.268-universal.jar"),
    path.join(LIBS, "net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar"),
  ];
  if (existsSync(MODS)) {
    for (const f of readdirSync(MODS).sort()) if (f.endsWith(".jar")) jars.push(path.join(MODS, f));
  }
  const py = `
import json, sys, zipfile
out = {}
for j in ${JSON.stringify(jars)}:
    try:
        z = zipfile.ZipFile(j)
    except Exception:
        continue
    for n in z.namelist():
        if n.endswith('.class'):
            out.setdefault(n[:-6], j)
print(json.dumps(out))
`;
  const r = run("python3", ["-c", py]);
  if (r.status !== 0) return new Map();
  const parsed = JSON.parse(r.out) as Record<string, string>;
  return new Map(Object.entries(parsed));
}

interface ClassApi {
  methods: Set<string>; // "name\0desc"
  methodNames: Set<string>;
  fields: Map<string, string>; // name -> descriptor
  parents: string[];
}

function classApi(loc: Map<string, string>, internalName: string): ClassApi | null {
  const jar = loc.get(internalName);
  if (jar === undefined) return null;
  const dotted = internalName.replace(/\//g, ".");
  const r = run("javap", ["-p", "-s", "-cp", jar, dotted]);
  if (r.status !== 0 || r.out.trim().length === 0) return null;
  const methods = new Set<string>();
  const methodNames = new Set<string>();
  const fields = new Map<string, string>();
  const parents: string[] = [];
  const lines = r.out.split(/\r?\n/);
  for (const line of lines) {
    if (!/^(public |protected )?(abstract )?(class|interface|enum)/.test(line.trim())) continue;
    const ext = /\bextends\s+([^,{]+(?:,\s*[^,{]+)*)/.exec(line);
    if (ext !== null) {
      for (const part of (ext[1] ?? "").split(",")) {
        const nm = part.trim().split(/\s+/)[0];
        if (nm !== undefined && nm.length > 0) parents.push(nm.replace(/\./g, "/"));
      }
    }
    const imp = /\bimplements\s+(.+)$/.exec(line);
    if (imp !== null) {
      for (const part of (imp[1] ?? "").split(",")) {
        const nm = part.trim().split(/\s+/)[0];
        if (nm !== undefined && nm.length > 0) parents.push(nm.replace(/\./g, "/"));
      }
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const descLine = (lines[i + 1] ?? "").trim();
    if (!line.trimEnd().endsWith(";") || !descLine.startsWith("descriptor:")) continue;
    const desc = descLine.slice("descriptor:".length).trim();
    const decl = line.trim();
    const paren = /([A-Za-z_$][\w$]*)\s*\(/.exec(decl);
    if (decl.includes("(") && paren !== null) {
      methodNames.add(paren[1]!);
      methods.add(`${paren[1]}\0${desc}`);
    } else {
      const f = /([A-Za-z_$][\w$]*)\s*;$/.exec(decl);
      if (f !== null) fields.set(f[1]!, desc);
    }
  }
  return { methods, methodNames, fields, parents };
}

interface Selector {
  name: string;
  desc: string | null;
}

function parseSelector(raw: string): Selector {
  const paren = raw.indexOf("(");
  if (paren < 0) return { name: raw, desc: null };
  return { name: raw.slice(0, paren), desc: raw.slice(paren) };
}

test("mixins: every selector resolves against the runtime jars (javap)", (t) => {
  if (!existsSync(JAR) || !existsSync(MODS)) {
    t.skip("frame-budget-compat jar or instance mods dir missing");
    return;
  }
  const listing = run("unzip", ["-Z1", JAR]);
  if (listing.status !== 0) {
    t.skip("unzip not on PATH");
    return;
  }
  const classes = listing.out
    .split(/\r?\n/)
    .filter((n) => /^framebudgetcompat\/mixin\/[^$]+\.class$/.test(n))
    .map((n) => n.slice(0, -6));
  assert.ok(classes.length >= 20, `expected >= 20 mixin classes, got ${classes.length}`);

  // Pass 1: read each mixin's annotations, collect target classes and @At owners.
  interface MixinInfo {
    dotted: string;
    text: string;
    targets: string[];
    selectors: string[];
    atTargets: Array<{ owner: string; rest: string }>;
  }
  const infos: MixinInfo[] = [];
  const needed = new Set<string>();
  for (const internal of classes) {
    const dotted = internal.replace(/\//g, ".");
    const v = run("javap", ["-p", "-v", "-cp", JAR, dotted]);
    assert.equal(v.status, 0, `javap failed for ${dotted}: ${v.err}`);
    const text = v.out;
    const targets: string[] = [];
    for (const m of text.matchAll(/targets=\[([^\]]*)\]/g)) {
      for (const s of (m[1] ?? "").matchAll(/"([^"]+)"/g)) targets.push((s[1] ?? "").replace(/\./g, "/"));
    }
    for (const m of text.matchAll(/value=\[class L([^;]+);\]/g)) targets.push(m[1] ?? "");
    const selectors: string[] = [];
    for (const m of text.matchAll(/method=\[([^\]]*)\]/g)) {
      for (const s of (m[1] ?? "").matchAll(/"([^"]+)"/g)) selectors.push(s[1] ?? "");
    }
    const atTargets: Array<{ owner: string; rest: string }> = [];
    for (const m of text.matchAll(/target="L([^;]+);([^"]+)"/g)) {
      atTargets.push({ owner: m[1] ?? "", rest: m[2] ?? "" });
    }
    for (const c of targets) needed.add(c);
    for (const a of atTargets) needed.add(a.owner);
    infos.push({ dotted, text, targets, selectors, atTargets });
  }
  const loc = fullIndex();
  const apiCache = new Map<string, ClassApi | null>();
  const api = (name: string): ClassApi | null => {
    if (apiCache.has(name)) return apiCache.get(name)!;
    const a = classApi(loc, name);
    apiCache.set(name, a);
    return a;
  };

  // Pass 2: verify.
  const problems: string[] = [];
  let checkedSelectors = 0;
  let checkedAtTargets = 0;
  let checkedShadows = 0;
  for (const info of infos) {
    if (info.targets.length === 0) {
      problems.push(`${info.dotted}: no @Mixin target found`);
      continue;
    }
    for (const tgt of info.targets) {
      if (api(tgt) === null) problems.push(`${info.dotted}: target class ${tgt} not found on the runtime classpath`);
    }
    for (const raw of info.selectors) {
      const sel = parseSelector(raw);
      checkedSelectors++;
      let found = false;
      for (const tgt of info.targets) {
        const a = api(tgt);
        if (a === null) continue;
        if (sel.desc !== null) {
          if (a.methods.has(`${sel.name}\0${sel.desc}`)) found = true;
        } else if (sel.name.endsWith("*") || sel.name.endsWith("+") || sel.name.includes("*")) {
          const prefix = sel.name.replace(/[*+{].*$/, "");
          for (const n of a.methodNames) if (n.startsWith(prefix)) found = true;
        } else if (a.methodNames.has(sel.name)) {
          found = true;
        }
        if (found) break;
      }
      if (!found) problems.push(`${info.dotted}: selector ${JSON.stringify(raw)} not found in ${info.targets.join(",")}`);
    }
    for (const { owner, rest } of info.atTargets) {
      checkedAtTargets++;
      if (/^(java|javax|jdk)\//.test(owner)) continue; // JDK classes are outside the game classpath
      const a = api(owner);
      if (a === null) {
        problems.push(`${info.dotted}: @At owner ${owner} not found`);
        continue;
      }
      // @At INVOKE/FIELD targets may resolve to a superclass member (e.g. BlockState ->
      // BlockStateBase, ServerLevel/ClientLevel -> Level): walk the superclass chain.
      const chain: ClassApi[] = [];
      const seen = new Set<string>();
      const queue: ClassApi[] = [a];
      seen.add(owner);
      while (queue.length > 0 && chain.length < 40) {
        const cur = queue.shift()!;
        chain.push(cur);
        for (const p of cur.parents) {
          if (seen.has(p)) continue;
          seen.add(p);
          const pa = api(p);
          if (pa !== null) queue.push(pa);
        }
      }
      const hasMethod = (name: string, desc: string): boolean => chain.some((c) => c.methods.has(`${name}\0${desc}`));
      const fieldDesc = (name: string): string | undefined => {
        for (const c of chain) if (c.fields.has(name)) return c.fields.get(name);
        return undefined;
      };
      const paren = rest.indexOf("(");
      const colon = rest.indexOf(":");
      if (paren >= 0) {
        const name = rest.slice(0, paren);
        const desc = rest.slice(paren);
        if (!hasMethod(name, desc)) problems.push(`${info.dotted}: @At method target L${owner};${rest} not found`);
      } else if (colon >= 0) {
        const name = rest.slice(0, colon);
        const desc = rest.slice(colon + 1);
        if (fieldDesc(name) !== desc) {
          problems.push(`${info.dotted}: @At field target L${owner};${rest} not found (have ${String(fieldDesc(name))})`);
        }
      } else {
        problems.push(`${info.dotted}: unparseable @At target L${owner};${rest}`);
      }
    }

    // @Shadow fields must be declared on the target class (not merely inherited).
    const lines = info.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if ((lines[i] ?? "").trim() !== "org.spongepowered.asm.mixin.Shadow") continue;
      let j = i;
      while (j >= 0 && !/^\s{2}\S.*;\s*$/.test(lines[j] ?? "")) j--;
      if (j < 0) continue;
      const decl = (lines[j] ?? "").trim();
      if (decl.includes("(")) continue; // shadowed method, covered via selectors
      const fm = /([A-Za-z_$][\w$]*)\s*;$/.exec(decl);
      if (fm === null) continue;
      const fname = fm[1]!;
      checkedShadows++;
      for (const tgt of info.targets) {
        const a = api(tgt);
        if (a !== null && !a.fields.has(fname)) {
          problems.push(`${info.dotted}: @Shadow field ${fname} is not declared on ${tgt}`);
        }
      }
    }

    // @Accessor(value="...") targets a field on the target class.
    for (const m of info.text.matchAll(/org\.spongepowered\.asm\.mixin\.gen\.Accessor\(\s*\n\s*value="([^"]+)"/g)) {
      const fname = m[1] ?? "";
      for (const tgt of info.targets) {
        const a = api(tgt);
        if (a !== null && !a.fields.has(fname)) {
          problems.push(`${info.dotted}: @Accessor field ${fname} is not declared on ${tgt}`);
        }
      }
    }
  }

  assert.deepEqual(problems, [], `mixin target resolution failed:\n${problems.join("\n")}`);
  assert.ok(checkedSelectors >= 25, `expected >= 25 method selectors checked, got ${checkedSelectors}`);
  assert.ok(checkedAtTargets >= 8, `expected >= 8 @At targets checked, got ${checkedAtTargets}`);
  assert.ok(checkedShadows >= 5, `expected >= 5 @Shadow fields checked, got ${checkedShadows}`);
});
