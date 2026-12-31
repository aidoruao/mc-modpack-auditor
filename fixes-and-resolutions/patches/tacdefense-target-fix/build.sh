#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MC_LIBRARIES="${MC_LIBRARIES:-/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries}"
MODS_DIR="${MODS_DIR:-/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26 HEXLANDS VERSION/mods}"
BUILD="$HERE/build"; CLASSES="$BUILD/classes"; JAR="$BUILD/tacdefense-target-fix-1.0.0.jar"
CP="$MC_LIBRARIES/net/neoforged/neoforge/21.1.268/neoforge-21.1.268-client.jar:$MC_LIBRARIES/net/neoforged/neoforge/21.1.268/neoforge-21.1.268-universal.jar:$MC_LIBRARIES/net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar:$MC_LIBRARIES/net/fabricmc/sponge-mixin/0.16.4+mixin.0.8.7/sponge-mixin-0.16.4+mixin.0.8.7.jar:$MODS_DIR/Base_Defenses_K9_NeoForge_1.21.1-1.0.0.jar:/tmp/jbstub"
mkdir -p "$CLASSES/META-INF"
[ -d "$CLASSES" ] && find "$CLASSES" -mindepth 1 -delete
mkdir -p "$CLASSES/META-INF"
find "$HERE/src" -name '*.java' | sort > "$BUILD/sources.txt"
javac --release 21 -encoding UTF-8 -cp "$CP" -d "$CLASSES" @"$BUILD/sources.txt"
cp "$HERE/src/tacdefensetargetfix.mixins.json" "$CLASSES/tacdefensetargetfix.mixins.json"
cp "$HERE/src/META-INF/neoforge.mods.toml" "$CLASSES/META-INF/neoforge.mods.toml"
rm -f "$JAR"
jar --create --date=2026-01-01T00:00:00Z --file "$JAR" -C "$CLASSES" .
echo "built $JAR"; sha256sum "$JAR"
