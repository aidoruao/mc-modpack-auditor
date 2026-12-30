#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MC_LIBRARIES="${MC_LIBRARIES:-/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries}"
VERSION="1.0.1"
BUILD="$HERE/build"
CLASSES="$BUILD/classes"
JARFILE="$BUILD/companion-ai-$VERSION.jar"

lib() {
  local p="$MC_LIBRARIES/$1"
  if [ ! -f "$p" ]; then
    echo "missing library: $p" >&2
    exit 1
  fi
  printf '%s' "$p"
}

CP="$(lib 'net/neoforged/neoforge/21.1.268/neoforge-21.1.268-client.jar'):$(lib 'net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar'):$(lib 'net/neoforged/neoforge/21.1.268/neoforge-21.1.268-universal.jar'):$(lib 'net/neoforged/fancymodloader/loader/4.0.45/loader-4.0.45.jar'):$(lib 'net/neoforged/mergetool/2.0.0/mergetool-2.0.0-api.jar'):$(lib 'net/neoforged/bus/8.0.5/bus-8.0.5.jar'):$(lib 'net/fabricmc/sponge-mixin/0.16.4+mixin.0.8.7/sponge-mixin-0.16.4+mixin.0.8.7.jar'):$(lib 'com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar'):$(lib 'com/mojang/datafixerupper/8.0.16/datafixerupper-8.0.16.jar'):$(lib 'com/google/code/gson/gson/2.10.1/gson-2.10.1.jar'):$(lib 'org/slf4j/slf4j-api/2.0.9/slf4j-api-2.0.9.jar'):$(lib 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3.jar'):$(lib 'org/lwjgl/lwjgl-opengl/3.3.3/lwjgl-opengl-3.3.3.jar')"

mkdir -p "$CLASSES/META-INF"
if [ -d "$CLASSES" ]; then find "$CLASSES" -mindepth 1 -delete; fi
mkdir -p "$CLASSES/META-INF"

find "$HERE/src" -name '*.java' | sort > "$BUILD/sources.txt"
javac --release 21 -encoding UTF-8 -cp "$CP" -d "$CLASSES" @"$BUILD/sources.txt"
cp "$HERE/src/META-INF/neoforge.mods.toml" "$CLASSES/META-INF/neoforge.mods.toml"
cp -R "$HERE/src/assets" "$CLASSES/assets"
rm -f "$JARFILE"
jar --create --date=2026-01-01T00:00:00Z --file "$JARFILE" -C "$CLASSES" .
echo "built $JARFILE"
sha256sum "$JARFILE"
