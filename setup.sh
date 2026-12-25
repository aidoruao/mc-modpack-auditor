#!/usr/bin/env bash
# mc-modpack-auditor — one-command requirement installer / ensurer.
#
# Verifies everything the auditor needs on this machine and installs anything
# missing with the platform package manager (apt/dnf/pacman/zypper/brew/apk)
# or nvm/fnm/volta/NodeSource/Homebrew for Node.js. Safe to re-run.
# Never touches any Minecraft instance directory.

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" || exit 1
cd "$ROOT" || exit 1

CHECK_ONLY=0
SKIP_DEV=0

usage() {
  cat <<'EOF'
mc-modpack-auditor setup — make sure this machine has everything the auditor needs.

Usage:
  ./setup.sh              check and install anything missing (one command)
  ./setup.sh --check      check only; install nothing (exit 1 if something is missing)
  ./setup.sh --skip-dev   skip npm ci (dev-only type checker)
  ./setup.sh --help

What it ensures:
  - Node.js >= 22.18 (runs the TypeScript directly; no build step)
  - unzip and zipinfo (reads mods/*.jar)
  - javap from a JDK (reads mixin class annotations)
  - optional: jps/jcmd (--live-dump), git, npm + dev dependencies

On Linux/WSL it uses apt-get / dnf / pacman / zypper / apk; on macOS Homebrew.
It never touches any Minecraft instance directory.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --check|--dry-run) CHECK_ONLY=1 ;;
    --skip-dev) SKIP_DEV=1 ;;
    -h|--help) usage; exit 0 ;;
    -y|--yes) : ;; # accepted for compatibility; setup never prompts
    *) printf 'setup: unknown option: %s\n\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done

say()  { printf '%s\n' "$*"; }
warn() { printf 'WARN: %s\n' "$*" >&2; }
err()  { printf 'ERROR: %s\n' "$*" >&2; }

have() { command -v "$1" >/dev/null 2>&1; }

is_root() { [ "$(id -u)" -eq 0 ]; }

run_root() {
  if is_root; then "$@"; else
    if have sudo; then sudo "$@"; else return 127; fi
  fi
}

run_stdin_root() {
  if is_root; then "$@"; elif have sudo; then sudo -E "$@"; else return 127; fi
}

node_version_ok() {
  have node || return 1
  node -e 'var v=process.versions.node.split(".").map(Number); var ok=v[0]>22||(v[0]===22&&v[1]>=18); process.exit(ok?0:1);' >/dev/null 2>&1
}

node_version_str() {
  if have node; then node -v 2>/dev/null | sed 's/^v//'; else echo "none"; fi
}

OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
IS_WSL=0
if [ "$OS_NAME" = "Linux" ] && grep -qi microsoft /proc/version 2>/dev/null; then IS_WSL=1; fi

PKG=""
if have apt-get; then PKG=apt
elif have dnf; then PKG=dnf
elif have pacman; then PKG=pacman
elif have zypper; then PKG=zypper
elif have brew; then PKG=brew
elif have apk; then PKG=apk
fi

apt_install() {
  if ! run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"; then
    say "apt-get update, then retry..."
    run_root env DEBIAN_FRONTEND=noninteractive apt-get update -y || return 1
    run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  fi
}

ensure_node() {
  if node_version_ok; then
    say "node v$(node_version_str) — ok"
    return 0
  fi
  if have node; then
    warn "node v$(node_version_str) is older than 22.18 (needed for native TypeScript execution)"
  else
    warn "node not found"
  fi
  if [ "$CHECK_ONLY" -eq 1 ]; then
    say "  would install Node.js >= 22.18 (nvm/fnm/volta/NodeSource/Homebrew/apk, whichever is available)"
    return 1
  fi

  local nvm_dir nvm_sh brew_prefix
  nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  nvm_sh="$nvm_dir/nvm.sh"
  if [ -s "$nvm_sh" ]; then
    say "installing Node.js 22 via nvm..."
    # shellcheck disable=SC1090
    . "$nvm_sh"
    nvm install 22 && nvm use 22 || true
    if node_version_ok; then
      say "node v$(node_version_str) — installed (nvm)"
      return 0
    fi
  fi

  if have fnm; then
    say "installing Node.js 22 via fnm..."
    fnm install 22 >/dev/null 2>&1 || true
    fnm use 22 >/dev/null 2>&1 || true
    if node_version_ok; then
      say "node v$(node_version_str) — installed (fnm)"
      return 0
    fi
  fi

  if have volta; then
    say "installing Node.js 22 via volta..."
    volta install node@22 || true
    if node_version_ok; then
      say "node v$(node_version_str) — installed (volta)"
      return 0
    fi
  fi

  case "$PKG" in
    apt)
      if have curl; then
        say "installing Node.js 22 via NodeSource (apt)..."
        if curl -fsSL https://deb.nodesource.com/setup_22.x | run_stdin_root bash -; then
          apt_install nodejs || true
        fi
      else
        warn "curl not found; cannot add the NodeSource repository automatically"
      fi
      ;;
    dnf)
      if have curl; then
        say "installing Node.js 22 via NodeSource (dnf)..."
        if curl -fsSL https://rpm.nodesource.com/setup_22.x | run_stdin_root bash -; then
          run_root dnf install -y nodejs || true
        fi
      else
        warn "curl not found; cannot add the NodeSource repository automatically"
      fi
      ;;
    pacman)
      run_root pacman -S --needed --noconfirm nodejs npm || true
      ;;
    zypper)
      run_root zypper --non-interactive install nodejs22 nodejs22-npm || \
        run_root zypper --non-interactive install nodejs npm || true
      ;;
    brew)
      brew install node@22 || true
      brew_prefix="$(brew --prefix node@22 2>/dev/null || true)"
      if [ -n "$brew_prefix" ]; then export PATH="$brew_prefix/bin:$PATH"; fi
      ;;
    apk)
      run_root apk add --no-cache nodejs npm || true
      ;;
    *) ;;
  esac
  hash -r 2>/dev/null || true
  if node_version_ok; then
    say "node v$(node_version_str) — installed"
    return 0
  fi
  err "could not install Node.js >= 22.18 automatically; install it manually (https://nodejs.org, or 'nvm install 22') and re-run ./setup.sh"
  return 1
}

ensure_unzip() {
  if have unzip && have zipinfo; then
    say "unzip + zipinfo — ok"
    return 0
  fi
  warn "unzip/zipinfo not found"
  if [ "$CHECK_ONLY" -eq 1 ]; then
    say "  would install: unzip (also provides zipinfo)"
    return 1
  fi
  case "$PKG" in
    apt) apt_install unzip || true ;;
    dnf) run_root dnf install -y unzip || true ;;
    pacman) run_root pacman -S --needed --noconfirm unzip || true ;;
    zypper) run_root zypper --non-interactive install unzip || true ;;
    brew) brew install unzip || true ;;
    apk) run_root apk add --no-cache unzip || true ;;
    *) ;;
  esac
  hash -r 2>/dev/null || true
  if have unzip && have zipinfo; then
    say "unzip + zipinfo — installed"
    return 0
  fi
  err "could not install unzip automatically; install the 'unzip' package (which provides zipinfo) and re-run ./setup.sh"
  return 1
}

ensure_jdk() {
  if have javap; then
    say "javap — ok ($(javap -version 2>/dev/null | head -n 1))"
    return 0
  fi
  warn "javap not found (needed to read mixin annotations from mods/*.jar)"
  if [ "$CHECK_ONLY" -eq 1 ]; then
    say "  would install: a JDK (OpenJDK 21+: openjdk-21-jdk-headless / java-21-openjdk-devel / jdk-openjdk / openjdk@21)"
    return 1
  fi
  local brew_prefix
  case "$PKG" in
    apt)
      apt_install openjdk-21-jdk-headless || apt_install default-jdk-headless || true
      ;;
    dnf) run_root dnf install -y java-21-openjdk-devel || true ;;
    pacman) run_root pacman -S --needed --noconfirm jdk-openjdk || true ;;
    zypper) run_root zypper --non-interactive install java-21-openjdk-devel || true ;;
    brew)
      brew install openjdk@21 || true
      brew_prefix="$(brew --prefix openjdk@21 2>/dev/null || true)"
      if [ -n "$brew_prefix" ]; then
        export PATH="$brew_prefix/bin:$PATH"
        warn "Homebrew JDK is keg-only: add 'export PATH=\"$brew_prefix/bin:\$PATH\"' to your shell profile to keep javap on PATH"
      fi
      ;;
    apk) run_root apk add --no-cache openjdk21-jdk || true ;;
    *) ;;
  esac
  hash -r 2>/dev/null || true
  if have javap; then
    say "javap — installed ($(javap -version 2>/dev/null | head -n 1))"
    return 0
  fi
  err "could not install a JDK automatically; install OpenJDK 21+ (which provides javap) and re-run ./setup.sh"
  return 1
}

build_jars() {
  local libs="${MC_LIBRARIES:-/mnt/c/Users/Aidor/curseforge/minecraft/Install/libraries}"
  local scripts=(
    "$ROOT/companion-mod/gl-forensics/build.sh"
    "$ROOT/fixes-and-resolutions/patches/depth-blit-stencil-compat/build.sh"
    "$ROOT/fixes-and-resolutions/patches/spore-path-throttle/build.sh"
  )
  if ! have javac || ! have jar; then
    warn "javac/jar not found; skipping the companion-mod and patch jar builds"
    return 0
  fi
  if [ ! -d "$libs" ]; then
    say "Minecraft libraries not found at $libs; skipping jar builds (set MC_LIBRARIES=<libraries dir> to build)"
    return 0
  fi
  if [ "$CHECK_ONLY" -eq 1 ]; then
    say "would build: gl-forensics-1.0.0.jar, depth-stencil-compat-1.0.0.jar, spore-path-throttle-1.0.0.jar (javac --release 21 + jar --date=2026-01-01T00:00:00Z)"
    return 0
  fi
  local s
  for s in "${scripts[@]}"; do
    say "building $(basename "$(dirname "$s")")/build.sh:"
    if MC_LIBRARIES="$libs" bash "$s"; then
      say "  ok"
    else
      warn "jar build failed: $s"
      return 1
    fi
  done
  return 0
}

ensure_dev() {
  if [ "$SKIP_DEV" -eq 1 ]; then
    say "skipping npm ci (--skip-dev)"
    return 0
  fi
  if ! have npm; then
    warn "npm not found; skipping dev dependencies (only needed for 'npm run typecheck')"
    return 0
  fi
  if [ -f package-lock.json ] && [ ! -d node_modules ]; then
    say "installing dev dependencies (npm ci)..."
    npm ci --no-fund --no-audit || warn "npm ci failed (optional: only needed for 'npm run typecheck')"
  else
    say "dev dependencies — already installed (or no package-lock.json)"
  fi
  return 0
}

FAILED=0

say "mc-modpack-auditor setup — repo: $ROOT"
if [ "$IS_WSL" -eq 1 ]; then say "environment: WSL2"; else say "environment: $OS_NAME"; fi
if [ -n "$PKG" ]; then say "package manager: $PKG"; else say "package manager: not detected (manual installs may be needed)"; fi
say ""

say "== Node.js =="
if ! ensure_node; then FAILED=1; fi
say ""
say "== Jar tools (unzip + zipinfo) =="
if ! ensure_unzip; then FAILED=1; fi
say ""
say "== JDK (javap) =="
if ! ensure_jdk; then FAILED=1; fi
say ""
say "== Companion-mod and patch jars =="
if ! build_jars; then FAILED=1; fi
say ""
say "== Dev dependencies (optional) =="
if [ "$CHECK_ONLY" -eq 0 ]; then
  if ! ensure_dev; then FAILED=1; fi
else
  say "skipped in --check mode"
fi
say ""

if have node; then
  say "== Verification checklist =="
  if ! node "$ROOT/scripts/doctor.ts"; then FAILED=1; fi
  say ""
else
  err "node is not available; cannot run the verification checklist"
  FAILED=1
fi

if [ "$FAILED" -ne 0 ]; then
  err "requirements incomplete — see the checklist above"
  exit 1
fi

say "All requirements satisfied."
say "Run the auditor: node src/run_audit.ts --instance \"/path/to/your/instance\""
exit 0
