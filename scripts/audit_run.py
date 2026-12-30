#!/usr/bin/env python3
"""Post-run log auditor for companion-ai (deterministic, read-only).

Parses the instance's logs/latest.log and reports:
  - companion-ai: event counts and the runtime markers present/missing
  - oscillation: >=4 retreat start/end transitions inside any 10 s window
  - AI_COMPANION snapshots (needs, gear, nearby counts)
  - HURT/DEATH for companionai:companion
Exit 0 always; findings are printed, not judged silently.
"""
import json, os, re, sys
from datetime import datetime

INSTANCE = "/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26"
LOG = os.path.join(INSTANCE, "logs/latest.log")

TS = re.compile(r"\[(\d{2}[A-Z][a-z]{2}\d{4} \d{2}:\d{2}:\d{2}\.\d{3})\]")

def parse_ts(line):
    m = TS.search(line)
    if not m:
        return None
    try:
        return datetime.strptime(m.group(1), "%d%b%Y %H:%M:%S.%f")
    except ValueError:
        return None

def main():
    if not os.path.exists(LOG):
        print(f"FAIL no log at {LOG}")
        return 1
    lines = open(LOG, encoding="utf-8", errors="ignore").read().splitlines()

    events = []  # (ts, kind, detail)
    snapshots = []
    hurts = []
    counts = {}
    for line in lines:
        ts = parse_ts(line)
        if ts is None:
            continue
        if "companion-ai: retreat start" in line:
            events.append((ts, "retreat_start", line.split("companion-ai: ", 1)[1][:90]))
            counts["retreat_start"] = counts.get("retreat_start", 0) + 1
        elif "companion-ai: retreat end" in line:
            events.append((ts, "retreat_end", ""))
            counts["retreat_end"] = counts.get("retreat_end", 0) + 1
        elif "companion-ai: gave " in line:
            counts["gave"] = counts.get("gave", 0) + 1
            events.append((ts, "gave", line.split("companion-ai: ", 1)[1][:90]))
        elif "companion-ai: craft " in line:
            counts["craft"] = counts.get("craft", 0) + 1
            events.append((ts, "craft", line.split("companion-ai: ", 1)[1][:90]))
        elif "companion-ai: gathered " in line:
            counts["gathered"] = counts.get("gathered", 0) + 1
            events.append((ts, "gathered", line.split("companion-ai: ", 1)[1][:90]))
        elif "planner loaded" in line:
            counts["planner_loaded"] = counts.get("planner_loaded", 0) + 1
            events.append((ts, "planner_loaded", ""))
        elif "disarmed companion" in line:
            counts["disarmed"] = counts.get("disarmed", 0) + 1
            events.append((ts, "disarmed", line.split("companion-ai: ", 1)[1][:90]))
        elif "respawned companion" in line:
            counts["respawned"] = counts.get("respawned", 0) + 1
        elif "AI_COMPANION" in line and "{" in line:
            try:
                obj = json.loads(line[line.index("{"):])
                snapshots.append((ts, obj))
            except Exception:
                pass
        elif "[FORENSICS]" in line and "companionai:companion" in line:
            try:
                obj = json.loads(line[line.index("{"):])
                hurts.append((ts, obj))
            except Exception:
                pass

    print("== companion-ai event counts ==")
    for k in sorted(counts):
        print(f"  {k}: {counts[k]}")

    print("\n== oscillation check (>=4 retreat transitions within 10 s) ==")
    retreats = [(t, k) for t, k, _ in events if k in ("retreat_start", "retreat_end")]
    flagged = 0
    i = 0
    while i < len(retreats):
        j = i
        while j + 1 < len(retreats) and (retreats[j + 1][0] - retreats[i][0]).total_seconds() <= 10.0:
            j += 1
        n = j - i + 1
        if n >= 4:
            flagged += 1
            print(f"  OSCILLATION {retreats[i][0].strftime('%H:%M:%S.%f')[:-3]}..{retreats[j][0].strftime('%H:%M:%S.%f')[:-3]}: {n} transitions in <=10 s")
            i = j + 1
        else:
            i += 1
    if flagged == 0:
        print("  none")

    print(f"\n== AI_COMPANION snapshots: {len(snapshots)} ==")
    for ts, obj in snapshots[-4:]:
        s = obj.get("self", {})
        n = obj.get("needs", {})
        near = obj.get("nearby", [])
        threats = sum(1 for e in near if e.get("threat"))
        print(f"  {ts.strftime('%H:%M:%S')} hp={s.get('hp')}/{s.get('max_hp')} main={s.get('gear', {}).get('mainhand', '')} "
              f"needs(h={n.get('hunger')},sat={n.get('saturation')},w={n.get('hydration')},t={n.get('body_temp')}) "
              f"nearby={len(near)} threats={threats}")

    print(f"\n== companion damage events: {len(hurts)} ==")
    for ts, obj in hurts[-6:]:
        print(f"  {ts.strftime('%H:%M:%S')} {obj.get('event')} {obj.get('damage_type')} {obj.get('damage_amount')} hp_after={obj.get('health_after')} attacker={obj.get('attacker_type')}")

    print("\n== runtime markers ==")
    markers = {
        "planner loaded": counts.get("planner_loaded", 0) > 0,
        "gathered": counts.get("gathered", 0) > 0,
        "craft": counts.get("craft", 0) > 0,
        "disarmed": counts.get("disarmed", 0) > 0,
        "respawned": counts.get("respawned", 0) > 0,
    }
    for k in sorted(markers):
        print(f"  {'PRESENT' if markers[k] else 'MISSING'} {k}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
