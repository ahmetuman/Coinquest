#!/usr/bin/env bash
# Coinquest: one-step setup and start (Linux).
#   ./setup.sh               -> installs what's missing, opens the firewall port, starts the game
#   PORT=4000 ./setup.sh     -> same, on another port
# Safe to run every time; already-done steps are skipped.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

PORT="${PORT:-3000}"
NODE_VERSION="v22.12.0"            # downloaded only if no Node.js 18+ is installed
RUNTIME_DIR="$PWD/.runtime"

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*"; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$*" >&2; exit 1; }

node_ok() { "$1" -e 'process.exit(parseInt(process.versions.node) >= 18 ? 0 : 1)' >/dev/null 2>&1; }

download() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then wget -qO "$2" "$1"
  else die "Need curl or wget to download Node.js"; fi
}

# ---- 1. Node.js ----
install_node() {
  local arch name tmp base
  case "$(uname -m)" in
    x86_64|amd64)  arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    armv7l)        arch=armv7l ;;
    *) die "Unsupported CPU '$(uname -m)'. Install Node.js 18+ yourself and re-run." ;;
  esac
  name="node-$NODE_VERSION-linux-$arch"
  base="https://nodejs.org/dist/$NODE_VERSION"
  say "Node.js 18+ not found. Downloading $name into .runtime/ (no system changes)"
  tmp="$(mktemp -d)"
  download "$base/$name.tar.gz" "$tmp/$name.tar.gz"
  download "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $name.tar.gz\$" SHASUMS256.txt | sha256sum -c --quiet -) \
    || { rm -rf "$tmp"; die "Checksum check failed for the Node.js download"; }
  rm -rf "$RUNTIME_DIR/node"
  mkdir -p "$RUNTIME_DIR"
  tar -xzf "$tmp/$name.tar.gz" -C "$RUNTIME_DIR"
  mv "$RUNTIME_DIR/$name" "$RUNTIME_DIR/node"
  rm -rf "$tmp"
}

if command -v node >/dev/null 2>&1 && node_ok node; then
  NODE="$(command -v node)"
else
  if ! node_ok "$RUNTIME_DIR/node/bin/node"; then install_node; fi
  NODE="$RUNTIME_DIR/node/bin/node"
fi
say "Using Node.js $("$NODE" --version) ($NODE)"

# ---- 2. Firewall (done once per port) ----
FW_MARK="$RUNTIME_DIR/firewall-$PORT"
if [ ! -e "$FW_MARK" ]; then
  SUDO=""
  if [ "$(id -u)" -ne 0 ]; then
    if command -v sudo >/dev/null 2>&1; then SUDO="sudo"; else SUDO="none"; fi
  fi
  opened=""
  if [ "$SUDO" = "none" ]; then
    warn "Not root and no sudo: can't check the firewall. If others can't connect, open TCP port $PORT."
  elif command -v ufw >/dev/null 2>&1; then
    say "Checking the ufw firewall for port $PORT (may ask for your password)"
    if ! ufw_status="$($SUDO ufw status 2>/dev/null)"; then
      warn "Couldn't read ufw status. If others can't connect, run: sudo ufw allow $PORT/tcp"
    elif grep -q "Status: active" <<<"$ufw_status"; then
      $SUDO ufw allow "$PORT/tcp" >/dev/null && opened=1 || warn "Could not add the ufw rule"
    else
      opened=1
    fi
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    say "Opening TCP port $PORT in firewalld (may ask for your password)"
    { $SUDO firewall-cmd --permanent --add-port="$PORT/tcp" >/dev/null && $SUDO firewall-cmd --reload >/dev/null && opened=1; } \
      || warn "Could not add the firewalld rule"
  else
    say "No active firewall found, so there's no port to open"
    opened=1
  fi
  if [ -n "$opened" ]; then mkdir -p "$RUNTIME_DIR" && touch "$FW_MARK"; fi
fi

# ---- 3. Start ----
say "Running rules self-test"
"$NODE" --test test/rules.test.js >/dev/null 2>&1 || die "Self-test failed. Run '$NODE --test test/rules.test.js' to see why."

say "Starting Coinquest on port $PORT"
export PORT
exec "$NODE" server.js
