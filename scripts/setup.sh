#!/usr/bin/env bash
# Nightscreen one-command setup for macOS (Homebrew) and Linux (Debian, Ubuntu, Arch).
#
#   curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash
#   bash scripts/setup.sh          (from a checkout)
#
# Installs what is missing (git, Node.js, mpv), installs npm dependencies,
# builds Nightscreen, starts Stremio's streaming server with NO_CORS=1, starts
# Nightscreen on http://localhost:3847 and opens nightscreen.wherekevin.is to pair.
# Safe to run again: finished steps are skipped. Takes no options.
#
# NIGHTSCREEN_DRY_RUN=1 prints what it would do and changes nothing (for CI).
set -euo pipefail

REPO_URL="https://github.com/idkwherekevinis/nightscreen.git"
CLONE_DIR="${NIGHTSCREEN_DIR:-$HOME/code/personal/stremio-anime-tv}"
PORT="${NIGHTSCREEN_PORT:-3847}"
APP_URL="http://localhost:${PORT}"
SITE_URL="https://nightscreen.wherekevin.is"
STREAM_PORT=11470
STREMIO_SERVER_URL="https://dl.strem.io/server/v4.25.3/desktop/server.js"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/nightscreen"
STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}/nightscreen"
DRY=0
[[ "${NIGHTSCREEN_DRY_RUN:-}" == "1" ]] && DRY=1
PAIRING_TOKEN=""
ROOT=""
OS=""
PKG=""
APT_UPDATED=0

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
skip() { printf '    ok: %s\n' "$*"; }
plan() { printf '    would: %s\n' "$*"; }
die() { printf '\nsetup: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# Run a command, or only print it in a dry run.
run() {
  if (( DRY )); then plan "$*"; return 0; fi
  "$@"
}

# --- Where the checkout is ---------------------------------------------------

is_checkout() { [[ -f "$1/package.json" ]] && grep -q '"name": "nightscreen"' "$1/package.json"; }

find_root() {
  local src="${BASH_SOURCE[0]:-}" dir
  # Piped from curl there is no script file; then the current folder decides.
  if [[ -n "$src" && -f "$src" ]]; then
    dir="$(cd "$(dirname "$src")/.." && pwd)"
    if is_checkout "$dir"; then ROOT="$dir"; return; fi
  fi
  if is_checkout "$PWD"; then ROOT="$PWD"; return; fi
  ROOT="$CLONE_DIR"
}

ensure_checkout() {
  if is_checkout "$ROOT"; then
    skip "checkout at $ROOT"
    return
  fi
  if (( DRY )); then plan "git clone $REPO_URL $ROOT"; return; fi
  have git || { step "Installing git"; pkg_install git; }
  [[ ! -e "$ROOT" ]] || die "$ROOT exists but isn't a Nightscreen checkout. Move it away, or set NIGHTSCREEN_DIR to another folder."
  step "Downloading Nightscreen into $ROOT"
  mkdir -p "$(dirname "$ROOT")"
  git clone --quiet "$REPO_URL" "$ROOT"
}

# --- System ------------------------------------------------------------------

detect_os() {
  case "$(uname -s)" in
    Darwin) OS=mac PKG=brew ;;
    Linux)
      OS=linux
      if have apt-get; then PKG=apt; elif have pacman; then PKG=pacman; fi
      ;;
    *) die "Supported: macOS and Linux (Debian, Ubuntu, Arch). On Windows use scripts/setup.ps1." ;;
  esac
}

as_root() {
  if [[ "$(id -u)" == "0" ]]; then
    run "$@"
  else
    have sudo || die "Installing packages needs sudo. Install git, nodejs, npm and mpv yourself, then run this again."
    run sudo "$@"
  fi
}

pkg_install() {
  case "$PKG" in
    brew) run brew install "$@" ;;
    pacman) as_root pacman -S --needed --noconfirm "$@" ;;
    apt)
      if (( ! APT_UPDATED )); then
        as_root apt-get update
        APT_UPDATED=1
      fi
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
      ;;
    *) die "No apt-get or pacman found. Install git, Node.js 20.9+ (with npm), mpv and curl yourself, then run this again." ;;
  esac
}

node_ok() {
  have node || return 1
  local v major minor
  v="$(node -v 2>/dev/null || true)"
  v="${v#v}"
  major="${v%%.*}"
  minor="${v#*.}"
  minor="${minor%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || return 1
  (( major > 20 || (major == 20 && minor >= 9) ))
}

die_node() {
  local msg
  msg="Node.js 20.9 or newer with npm is required (found: $(node -v 2>/dev/null || echo none))."
  if [[ "$PKG" == apt ]]; then
    msg+=" Your distribution's packaged Node.js may be too old. Get a newer one from https://nodejs.org/en/download or a version manager such as nvm, then run this again."
  fi
  die "$msg"
}

ensure_tools() {
  step "Checking tools"
  if [[ "$OS" == mac ]]; then
    export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
    if ! have brew; then
      die "Homebrew isn't installed. Install it from https://brew.sh and run this again."
    fi
  fi

  if have git; then skip "git"; else step "Installing git"; pkg_install git; fi

  if node_ok && have npm; then
    skip "Node.js $(node -v)"
  else
    step "Installing Node.js"
    if [[ "$OS" == mac ]]; then pkg_install node || die_node; else pkg_install nodejs npm || die_node; fi
    if (( ! DRY )) && { ! node_ok || ! have npm; }; then die_node; fi
  fi

  if have mpv || [[ "$OS" == mac && ( -d /Applications/mpv.app || -d "$HOME/Applications/mpv.app" ) ]]; then
    skip "mpv"
  else
    step "Installing mpv"
    pkg_install mpv
  fi

  if have curl; then skip "curl"; else step "Installing curl"; pkg_install curl; fi
}

# --- Nightscreen -------------------------------------------------------------

ensure_dependencies() {
  step "Installing Nightscreen's dependencies"
  local stamp="$ROOT/node_modules/.nightscreen-lock"
  if [[ -d "$ROOT/node_modules/next" && -f "$stamp" ]] && cmp -s "$ROOT/package-lock.json" "$stamp"; then
    skip "npm packages already installed"
    return
  fi
  if (( DRY )); then plan "npm ci (in $ROOT)"; return; fi
  (cd "$ROOT" && npm ci --no-audit --no-fund)
  cp "$ROOT/package-lock.json" "$stamp"
}

ensure_build() {
  step "Building Nightscreen"
  if [[ -f "$ROOT/.next/BUILD_ID" ]] &&
    [[ -z "$(find "$ROOT/src" "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/next.config.ts" -newer "$ROOT/.next/BUILD_ID" -print -quit 2>/dev/null)" ]]; then
    skip "build is up to date"
    return
  fi
  if (( DRY )); then plan "npm run build (in $ROOT)"; return; fi
  (cd "$ROOT" && npm run build >/dev/null)
}

ensure_env_file() {
  [[ -f "$ROOT/.env.local" || ! -f "$ROOT/.env.example" ]] && return 0
  run cp "$ROOT/.env.example" "$ROOT/.env.local"
}

# The pairing token lets the website call the setup actions on this computer.
ensure_pairing_token() {
  local file="$ROOT/data/.setup-token"
  step "Pairing token"
  if [[ -s "$file" ]]; then
    skip "already created (kept in data/.setup-token)"
    return
  fi
  if (( DRY )); then plan "create data/.setup-token and print it once"; return; fi
  mkdir -p "$ROOT/data"
  PAIRING_TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
  (umask 077 && printf '%s\n' "$PAIRING_TOKEN" >"$file")
}

# --- Stremio streaming server ------------------------------------------------

stream_up() { curl -fsS --max-time 2 "http://127.0.0.1:${STREAM_PORT}/stats.json" >/dev/null 2>&1; }

stream_cors_ok() {
  local headers
  headers="$(curl -sS --max-time 2 -D - -o /dev/null -H 'Origin: https://nightscreen.wherekevin.is' \
    "http://127.0.0.1:${STREAM_PORT}/stats.json" 2>/dev/null || true)"
  grep -qi '^access-control-allow-origin:' <<<"$headers"
}

docker_ready() { have docker && docker info >/dev/null 2>&1; }

port_pids() {
  if have lsof; then
    lsof -tiTCP:"$STREAM_PORT" -sTCP:LISTEN 2>/dev/null || true
  elif have ss; then
    ss -ltnpH "sport = :$STREAM_PORT" 2>/dev/null | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u || true
  elif have fuser; then
    fuser "${STREAM_PORT}/tcp" 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+$' || true
  fi
}

# Stop whatever serves port 11470, but only if it is Stremio's server.
stop_stream_listener() {
  if docker_ready && grep -qx nightscreen-stremio <<<"$(docker ps --format '{{.Names}}' 2>/dev/null || true)"; then
    docker stop nightscreen-stremio >/dev/null || true
  fi
  local pid cmd
  for pid in $(port_pids); do
    cmd="$(ps -o args= -p "$pid" 2>/dev/null || true)"
    if grep -qiE 'stremio|server\.js' <<<"$cmd"; then
      kill "$pid" 2>/dev/null || true
    fi
  done
}

wait_for_stream() {
  local _
  for _ in $(seq 1 60); do
    stream_up && return 0
    sleep 0.5
  done
  return 1
}

start_stream_docker() {
  if grep -qx nightscreen-stremio <<<"$(docker ps -a --format '{{.Names}}' 2>/dev/null || true)"; then
    run docker start nightscreen-stremio >/dev/null
  else
    run docker run -d --name nightscreen-stremio --restart unless-stopped \
      -e NO_CORS=1 -p "127.0.0.1:${STREAM_PORT}:11470" stremio/server:latest >/dev/null
  fi
}

start_stream_node() {
  local dir="$DATA_HOME/stremio-server"
  if [[ ! -s "$dir/server.js" ]]; then
    say "    downloading Stremio's streaming server"
    run mkdir -p "$dir"
    run curl -fsSL -o "$dir/server.js" "$STREMIO_SERVER_URL"
  fi
  if (( DRY )); then plan "NO_CORS=1 node $dir/server.js (in the background)"; return; fi
  mkdir -p "$dir" "$STATE_HOME"
  (
    cd "$dir"
    NO_CORS=1 APP_PATH="$dir/data" nohup node "$dir/server.js" >>"$STATE_HOME/stremio-server.log" 2>&1 &
    echo $! >"$dir/server.pid"
  )
}

ensure_stream_server() {
  step "Stremio streaming server (port $STREAM_PORT)"
  if stream_up; then
    if stream_cors_ok; then
      skip "running with NO_CORS"
      return
    fi
    # Usually the Stremio desktop app started it without NO_CORS.
    say "    running without NO_CORS; restarting it with NO_CORS=1"
    if (( DRY )); then plan "stop the streaming server on port $STREAM_PORT"; fi
    if (( ! DRY )); then
      stop_stream_listener
      local _
      for _ in $(seq 1 20); do stream_up || break; sleep 0.25; done
      if stream_up; then
        say "    note: couldn't stop it. Quit Stremio and run this again."
        return
      fi
    fi
  fi
  if docker_ready; then
    say "    starting it with Docker"
    start_stream_docker
  else
    say "    starting the standalone server"
    start_stream_node
  fi
  if (( DRY )); then return; fi
  wait_for_stream || die "The streaming server didn't start. See $STATE_HOME/stremio-server.log"
  skip "running with NO_CORS=1"
}

# --- Start -------------------------------------------------------------------

app_up() { curl -sS --max-time 1 -o /dev/null "http://127.0.0.1:${PORT}/api/health" 2>/dev/null; }

start_app() {
  step "Starting Nightscreen"
  if app_up; then skip "already running at $APP_URL"; return; fi
  if (( DRY )); then plan "npm run start (in the background, port $PORT)"; return; fi
  mkdir -p "$STATE_HOME"
  (
    cd "$ROOT"
    PORT="$PORT" nohup npm run start >>"$STATE_HOME/server.log" 2>&1 &
    echo $! >"$STATE_HOME/server.pid"
  )
  local _
  for _ in $(seq 1 120); do
    if app_up; then skip "running at $APP_URL"; return; fi
    sleep 0.5
  done
  die "Nightscreen didn't start. See $STATE_HOME/server.log"
}

open_app() {
  if (( DRY )); then plan "open $SITE_URL in the browser"; return; fi
  if [[ "$OS" == mac ]]; then
    open "$SITE_URL" >/dev/null 2>&1 || true
  elif have xdg-open; then
    xdg-open "$SITE_URL" >/dev/null 2>&1 || true
  fi
}

main() {
  if (( $# )); then
    die "This script takes no options. Set NIGHTSCREEN_DRY_RUN=1 to preview it."
  fi
  detect_os
  find_root
  (( DRY )) && say "(dry run: nothing will be changed)"
  ensure_checkout
  ensure_tools
  if (( DRY )) && ! is_checkout "$ROOT"; then
    plan "npm ci, npm run build and the pairing token, inside $ROOT"
  else
    ensure_dependencies
    ensure_env_file
    ensure_build
    ensure_pairing_token
  fi
  ensure_stream_server
  start_app
  open_app
  step "Done"
  say "Nightscreen: $APP_URL"
  if [[ -n "$PAIRING_TOKEN" ]]; then
    say "Pairing token (shown only this once; paste it into the website if it asks):"
    say "  $PAIRING_TOKEN"
  fi
}

main "$@"
