#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MC_LIBRARIES="${MC_LIBRARIES:-/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries}"
MODS_DIR="${MODS_DIR:-/mnt/c/Users/Aidor/curseforge/minecraft/Instances/neoforge 1.21.1 Hoctopus Modpack 12-20-26/mods}"
VERSION="1.0.0"
BUILD="$HERE/build"
CLASSES="$BUILD/classes"
JARFILE="$BUILD/frame-budget-compat-$VERSION.jar"

lib() {
  local p="$MC_LIBRARIES/$1"
  if [ ! -f "$p" ]; then
    echo "missing library: $p" >&2
    exit 1
  fi
  printf '%s' "$p"
}

modjar() {
  local p="$MODS_DIR/$1"
  if [ ! -f "$p" ]; then
    echo "missing mod jar: $p" >&2
    exit 1
  fi
  printf '%s' "$p"
}

CP="$(lib 'net/neoforged/neoforge/21.1.268/neoforge-21.1.268-client.jar'):$(lib 'net/minecraft/client/1.21.1-20240808.144430/client-1.21.1-20240808.144430-srg.jar'):$(lib 'net/neoforged/neoforge/21.1.268/neoforge-21.1.268-universal.jar'):$(lib 'net/neoforged/fancymodloader/loader/4.0.45/loader-4.0.45.jar'):$(lib 'net/neoforged/bus/8.0.5/bus-8.0.5.jar'):$(lib 'net/neoforged/mergetool/2.0.0/mergetool-2.0.0-api.jar'):$(lib 'net/fabricmc/sponge-mixin/0.16.4+mixin.0.8.7/sponge-mixin-0.16.4+mixin.0.8.7.jar'):$(lib 'org/slf4j/slf4j-api/2.0.9/slf4j-api-2.0.9.jar'):$(lib 'it/unimi/dsi/fastutil/8.5.12/fastutil-8.5.12.jar'):$(lib 'org/joml/joml/1.10.5/joml-1.10.5.jar'):$(modjar 'chunkanimatorneoforge-1.21.1-1.2.0.jar'):$(modjar 'spatial-gui-1.13.3-1.21.1-neoforge.jar'):$(modjar 'turbofps-1.9.0.jar'):$(modjar 'hardcore_true_darkness-6.1.jar'):$(modjar 'spookydoors-neoforge-1.21.1-21.1.15.jar'):$(modjar 'immersive_seasons-neoforge-3.0.9-1.21.1.jar'):$(modjar 'celestech-0.1.14-alpha-1.21.1-neoforge.jar')"

mkdir -p "$CLASSES/META-INF"
if [ -d "$CLASSES" ]; then find "$CLASSES" -mindepth 1 -delete; fi
mkdir -p "$CLASSES/META-INF"

find "$HERE/src" -name '*.java' | sort > "$BUILD/sources.txt"
javac --release 21 -encoding UTF-8 -cp "$CP" -d "$CLASSES" @"$BUILD/sources.txt"
cp "$HERE/src/framebudgetcompat.mixins.json" "$CLASSES/framebudgetcompat.mixins.json"
cp "$HERE/src/META-INF/neoforge.mods.toml" "$CLASSES/META-INF/neoforge.mods.toml"
rm -f "$JARFILE"
jar --create --date=2026-01-01T00:00:00Z --file "$JARFILE" -C "$CLASSES" .
echo "built $JARFILE"
sha256sum "$JARFILE"
