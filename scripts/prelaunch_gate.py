#!/usr/bin/env python3
"""Deterministic pre-launch verification gate for companion-ai.

Sections: normative spec audit, bytecode invariants (javap), unit tests,
game environment preconditions, static-vs-runtime separation.
Exit code 0 only when every check passes; each failure prints FAIL <id>: reason.
"""
import hashlib, json, os, re, subprocess, sys

ROOT = "/home/idor/mc-modpack-auditor"
MOD = os.path.join(ROOT, "companion-mod/companion-ai")
JAR = os.path.join(MOD, "build/companion-ai-1.0.1.jar")
INSTANCE = "/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26"
DEPLOYED = os.path.join(INSTANCE, "mods/companion-ai-1.0.1.jar")
SRC = os.path.join(MOD, "src/companionai")
LIB = "/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries"
MCJAR = os.path.join(LIB, "net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar")
GSON = os.path.join(LIB, "com/google/code/gson/gson/2.10.1/gson-2.10.1.jar")

results = []  # (section, id, ok, detail)

def check(section, cid, ok, detail=""):
    results.append((section, cid, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + f"[{section}] {cid}" + (": " + detail if detail else ""))
    return ok

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def javap(*args):
    return subprocess.run(["javap", *args], capture_output=True, text=True, cwd=MOD).stdout

# ---- 1. normative: no third-party mod ids in core behaviour packages ----
FORBIDDEN = re.compile(r'"(spore|legendarysurvivaloverhaul|immersive_aircraft|cataclysm|recruits|lategamegolems)[:"]')
violations = []
for pkg in ("entity", "planner"):
    base = os.path.join(SRC, pkg)
    for dirpath, _, files in os.walk(base):
        for fn in sorted(files):
            if not fn.endswith(".java"):
                continue
            p = os.path.join(dirpath, fn)
            for i, line in enumerate(open(p, encoding="utf-8"), 1):
                if FORBIDDEN.search(line):
                    violations.append(f"{os.path.relpath(p, SRC)}:{i}")
check("normative", "mod_ids_only_in_compat_or_command", not violations, ", ".join(violations[:5]) or "none")

compat = os.path.join(SRC, "compat/ModCompat.java")
check("normative", "compat_layer_exists", os.path.exists(compat), compat)

# ---- 2. bytecode invariants ----
if os.path.exists(JAR):
    check("bytecode", "source_jar_exists", True, sha256(JAR)[:16])
else:
    check("bytecode", "source_jar_exists", False, JAR)

if os.path.exists(DEPLOYED) and os.path.exists(JAR):
    same = sha256(JAR) == sha256(DEPLOYED)
    check("bytecode", "sha256_parity", same, sha256(DEPLOYED))
else:
    check("bytecode", "sha256_parity", False, "jar missing")

cp = JAR + ":" + MCJAR
ent = javap("-p", "-c", "-classpath", cp, "companionai.entity.CompanionEntity")
order = []
for m in re.finditer(r"addGoal:\(ILnet/minecraft/world/entity/ai/goal/Goal;\)V", ent):
    tail = ent[max(0, m.start() - 900):m.start()]
    names = re.findall(r"companionai/entity/goal/(Companion\w+)", tail)
    order.append(names[-1] if names else None)
# simpler: locate each class name position relative to addGoal calls
# Parse registerGoals sequentially: for each addGoal call take the goal class (either a
# `new Class` or a field descriptor `Lcompanionai/entity/goal/...Goal;`) and the priority
# constant that precedes it in the same call sequence.
rg_idx = ent.find("protected void registerGoals")
rg = ent[rg_idx:] if rg_idx >= 0 else ent
rg = rg[:rg.find("\n\n")] if rg.find("\n\n") > 0 else rg[:6000]
# Split at each `getfield ... goalSelector` line; within each segment the constant right
# after it is the priority and the goal class is either `new ... Class` or a field ref.
prio = {}
segs = rg.split("Field goalSelector:")
for seg in segs[1:]:
    m = re.search(r"iconst_([0-5])|bipush\s+(\d+)", seg)
    refs = re.findall(r"companionai/entity/goal/(\w+Goal)", seg)
    if m and refs:
        prio[refs[0]] = int(m.group(1)) if m.group(1) else int(m.group(2))
for name in ("HardcoreSelfPreservationGoal", "CompanionCombatGoal", "CompanionWorkGoal", "CompanionNeedsGoal", "CompanionOrderGoal"):
    val = prio.get(name)
    check("bytecode", f"goal_{name}_priority", val is not None, str(val))
check("bytecode", "priority_0_self_preservation", prio.get("HardcoreSelfPreservationGoal") == 0, str(prio))
check("bytecode", "priority_2_needs_goal", prio.get("CompanionNeedsGoal") == 2, str(prio))
check("bytecode", "priority_3_combat_goal", prio.get("CompanionCombatGoal") == 3, str(prio))
check("bytecode", "priority_5_order_goal", prio.get("CompanionOrderGoal") == 5, str(prio))
check("bytecode", "priority_4_work_goal", prio.get("CompanionWorkGoal") == 4, str(prio))

# ---- static goal-flag starvation check ----
# A continuous goal (CompanionOrderGoal: canUse() true whenever the owner is online) holding
# MOVE/LOOK at a higher precedence (lower number) than an episodic task goal (Work/Combat)
# starves it, because WrappedGoal.canBeReplacedBy requires incoming priority < current.
goal_flags = {}
for name in ("CompanionOrderGoal", "CompanionWorkGoal", "CompanionCombatGoal", "CompanionNeedsGoal", "HardcoreSelfPreservationGoal"):
    out = javap("-p", "-c", "-classpath", cp, "companionai.entity.goal." + name)
    ctor = out[out.find("Code:") : out.find("Code:") + 4000] if "Code:" in out else ""
    flags = sorted(set(re.findall(r"Goal\$Flag\.(\w+)", ctor)))
    goal_flags[name] = flags
print("  goal flags: " + "; ".join(f"{k}={v}" for k, v in sorted(goal_flags.items())))
for episodic in ("CompanionWorkGoal", "CompanionCombatGoal"):
    shared = set(goal_flags.get(episodic, [])) & set(goal_flags.get("CompanionOrderGoal", []))
    order_p = prio.get("CompanionOrderGoal")
    ep_p = prio.get(episodic)
    starved = bool(shared) and order_p is not None and ep_p is not None and order_p < ep_p
    check("bytecode", f"no_starvation_{episodic}", not starved,
          f"shared={sorted(shared)} order_p={order_p} episodic_p={ep_p}")

ev = javap("-p", "-c", "-classpath", cp, "companionai.CompanionEvents")
check("bytecode", "pending_respawns_wired", "PendingRespawns" in ev, "")
pr = javap("-p", "-classpath", cp, "companionai.PendingRespawns")
check("bytecode", "saveddata_subclass", "SavedData" in pr, "")

wg = javap("-p", "-c", "-classpath", cp, "companionai.entity.goal.CompanionWorkGoal")
check("bytecode", "work_goal_scan_throttled", "LOG_SCAN_INTERVAL" in wg and "scanLog" in wg, "")
cmd = javap("-p", "-classpath", cp, "companionai.command.CompanionCommands")
check("bytecode", "disarm_command", "disarm" in cmd, "")

# ---- 3. unit tests: CraftPlanner against recipes.json ----
if os.path.exists(JAR):
    test = r'''
import companionai.planner.*;
import java.nio.file.*;
import java.util.*;
public class GatePlannerTest {
  public static void main(String[] a) throws Exception {
    RecipeBook b = RecipeBook.load(Path.of(a[0]));
    if (b.size() < 1000) { System.err.println("too few recipes: " + b.size()); System.exit(2); }
    CraftPlanner p = new CraftPlanner(b);
    Map<String,Integer> inv = new LinkedHashMap<>();
    CraftPlanner.Plan empty = p.plan("minecraft:wooden_sword", inv);
    if (empty.feasible()) { System.err.println("empty should be infeasible"); System.exit(3); }
    inv.put("minecraft:oak_log", 1);
    CraftPlanner.Plan one = p.plan("minecraft:wooden_sword", inv);
    if (!one.feasible() || one.steps().size() < 3) { System.err.println("1 log should plan 3 steps: " + one.steps()); System.exit(4); }
    System.out.println("recipes=" + b.size() + " empty_missing=" + empty.missing() + " one_log_steps=" + one.steps().size());
  }
}'''
    with open("/tmp/GatePlannerTest.java", "w") as f:
        f.write(test)
    r = subprocess.run(["javac", "-cp", f"{MOD}/build/classes:{GSON}", "-d", "/tmp", "/tmp/GatePlannerTest.java"], capture_output=True, text=True)
    if r.returncode == 0:
        rec = os.path.join(INSTANCE, "companion-ai/recipes.json")
        r2 = subprocess.run(["java", "-cp", f"/tmp:{MOD}/build/classes:{GSON}", "GatePlannerTest", rec], capture_output=True, text=True)
        check("unit", "craft_planner", r2.returncode == 0, (r2.stdout + r2.stderr).strip()[:200])
    else:
        check("unit", "craft_planner", False, r.stderr.strip()[:200])

# ---- 4. environment preconditions ----
opts = os.path.join(INSTANCE, "options.txt")
ok = os.path.exists(opts) and any(l.strip() == "pauseOnLostFocus:false" for l in open(opts, encoding="utf-8", errors="ignore"))
check("env", "pause_on_lost_focus_false", ok, opts)
rec = os.path.join(INSTANCE, "companion-ai/recipes.json")
if os.path.exists(rec):
    n = len(json.load(open(rec, encoding="utf-8")))
    check("env", "recipes_json_gt_3000", n > 3000, f"{n} recipes")
else:
    check("env", "recipes_json_gt_3000", False, "missing")
cfg = os.path.join(INSTANCE, "config/companion-ai.json")
try:
    c = json.load(open(cfg, encoding="utf-8"))
    check("env", "config_valid", True, f"api_enabled={c.get('api_enabled')} targetable_by_mobs={c.get('targetable_by_mobs')}")
except Exception as e:
    check("env", "config_valid", False, str(e))

# ---- 5. static vs runtime separation ----
log = os.path.join(INSTANCE, "logs/latest.log")
runtime = set()
if os.path.exists(log):
    text = open(log, encoding="utf-8", errors="ignore").read()
    for marker in ("needs eat attempted=true", "needs drink attempted=true", "retreat start",
                   "companion-ai: gave ", "companion-ai: craft ", "companion-ai: gathered ",
                   "respawned companion", "planner loaded", "disarmed", "AI_COMPANION"):
        if marker in text:
            runtime.add(marker.strip())
print("STATIC_VERIFIED: bytecode + unit checks above")
print("RUNTIME_VERIFIED (seen in latest.log): " + (", ".join(sorted(runtime)) if runtime else "none"))
print("RUNTIME_UNVERIFIED: " + ", ".join(sorted(set(["planner loaded", "companion-ai: gathered", "companion-ai: craft", "respawned companion", "disarmed"]) - runtime)))

fails = [r for r in results if not r[2]]
print(f"\nSUMMARY: {len(results) - len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
