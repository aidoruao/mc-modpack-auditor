#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MC_LIBRARIES="${MC_LIBRARIES:-/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries}"
HEXLANDS_MODS="${HEXLANDS_MODS:-/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26 HEXLANDS VERSION/mods}"
BUILD="$HERE/build"; CLASSES="$BUILD/classes"
JAR="$BUILD/hexlands-fabric-seed-1.0.0.jar"
CP="$(ls "$MC_LIBRARIES"/net/neoforged/neoforge/21.1.268/neoforge-21.1.268-client.jar):$(ls "$MC_LIBRARIES"/net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar):$(ls "$MC_LIBRARIES"/net/fabricmc/sponge-mixin/0.16.4+mixin.0.8.7/sponge-mixin-0.16.4+mixin.0.8.7.jar):$(ls "$HEXLANDS_MODS"/hexlands-neoforge-1.21-6.0.0.jar)"
mkdir -p "$CLASSES/META-INF"
[ -d "$CLASSES" ] && find "$CLASSES" -mindepth 1 -delete
mkdir -p "$CLASSES/META-INF"
javac --release 21 -encoding UTF-8 -cp "$CP" -d "$CLASSES" "$HERE/src/hexlandsfabricseed/mixin/HexRandomStateSeedMixin.java"
cp "$HERE/src/hexlandsfabricseed.mixins.json" "$CLASSES/hexlandsfabricseed.mixins.json"
cp "$HERE/src/META-INF/neoforge.mods.toml" "$CLASSES/META-INF/neoforge.mods.toml"
rm -f "$JAR"
jar --create --date=2026-01-01T00:00:00Z --file "$JAR" -C "$CLASSES" .
echo "built $JAR"; sha256sum "$JAR"
