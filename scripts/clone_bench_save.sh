#!/usr/bin/env bash
# Clone saves/12A ACTIVE to saves/12A_BENCH so aggressive (off-thread / benchmark) builds can be
# tested without touching the primary save. Read-only on the source; never overwrites an existing
# 12A_BENCH (use --force to replace it, with a backup of the old bench copy).
set -euo pipefail

INSTANCE="${INSTANCE:-/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26}"
SRC="$INSTANCE/saves/12A ACTIVE"
DST="$INSTANCE/saves/12A_BENCH"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

if [ ! -d "$SRC" ]; then
  echo "clone_bench_save: source save missing: $SRC" >&2
  exit 1
fi
if [ -d "$DST" ] && [ "$FORCE" -eq 0 ]; then
  echo "clone_bench_save: $DST exists; pass --force to replace it" >&2
  exit 1
fi
if [ -d "$DST" ] && [ "$FORCE" -eq 1 ]; then
  BAK="$DST.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$DST" "$BAK"
  echo "clone_bench_save: previous bench save moved to $BAK"
fi

# rsync when available (resumable, preserves timestamps); cp -a otherwise.
if command -v rsync >/dev/null 2>&1; then
  rsync -a --info=progress2 "$SRC/" "$DST/"
else
  cp -a "$SRC" "$DST"
fi

# Drop the session lock: the clone is a copy, the original's lock must not be held by it.
rm -f "$DST/session.lock"

SRC_FILES=$(find "$SRC" -type f ! -name session.lock | wc -l)
DST_FILES=$(find "$DST" -type f ! -name session.lock | wc -l)
echo "clone_bench_save: $SRC -> $DST ($DST_FILES files; source has $SRC_FILES without session.lock)"
[ "$SRC_FILES" -eq "$DST_FILES" ]
