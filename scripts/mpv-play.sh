#!/usr/bin/env bash
# Launch mpv, then tell Nightscreen how it ended: at the end of the episode
# (play the next one), closed by hand (stop TV mode and remember the spot),
# or failed to play (skip to the next episode now, not when its time is up).
set -uo pipefail

PORT="${NIGHTSCREEN_PORT:-3847}"
URL="http://127.0.0.1:${PORT}/api/tv"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOKEN_FILE="${NIGHTSCREEN_DATA_DIR:-${ROOT}/data}/.internal-token"
# Which launch this is, so Nightscreen can ignore a report from an older mpv.
LAUNCH_ID="${NIGHTSCREEN_LAUNCH_ID:-}"
[[ "$LAUNCH_ID" =~ ^[A-Za-z0-9-]{1,64}$ ]] || LAUNCH_ID=""

# Temp files are for this user only (the header file holds the token).
umask 077
TMP_DIR="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}"
[[ -d "$TMP_DIR" && -w "$TMP_DIR" ]] || TMP_DIR="${TMPDIR:-/tmp}"

# mpv-nightscreen-close.lua writes "<position> <duration>" here when closed by hand.
NIGHTSCREEN_CLOSE_FILE="$(mktemp "${TMP_DIR}/nightscreen-close.XXXXXX" 2>/dev/null || true)"
export NIGHTSCREEN_CLOSE_FILE
HEADER_FILE=""
cleanup() {
  [[ -n "$NIGHTSCREEN_CLOSE_FILE" ]] && rm -f "$NIGHTSCREEN_CLOSE_FILE"
  [[ -n "$HEADER_FILE" ]] && rm -f "$HEADER_FILE"
}
trap cleanup EXIT

"${NIGHTSCREEN_MPV_BIN:-mpv}" "$@"
code=$?

tell() {
  local body="$1"
  if [[ -n "$LAUNCH_ID" ]]; then
    body="${body%\}},\"launchId\":\"${LAUNCH_ID}\"}"
  fi
  local headers=(-H 'Content-Type: application/json')
  # Lets the callback through when the app has a PIN set (NIGHTSCREEN_PIN).
  # The token goes in a file curl reads (-H @file), never on the command
  # line, where any user could see it in the process list.
  if [[ -r "$TOKEN_FILE" ]]; then
    HEADER_FILE="$(mktemp "${TMP_DIR}/nightscreen-header.XXXXXX" 2>/dev/null || true)"
    if [[ -n "$HEADER_FILE" ]]; then
      printf 'X-Nightscreen-Token: %s\n' "$(tr -d '[:space:]' <"$TOKEN_FILE")" >"$HEADER_FILE"
      headers+=(-H "@${HEADER_FILE}")
    fi
  fi
  curl -fsS --max-time 8 -X POST "$URL" "${headers[@]}" -d "$body" >/dev/null 2>&1 || true
  if [[ -n "$HEADER_FILE" ]]; then
    rm -f "$HEADER_FILE"
    HEADER_FILE=""
  fi
}

case "$code" in
  # Reached the end of the file: on to the next episode.
  0) tell '{"action":"ended"}' ;;
  # Closed by hand (q, the window's close button, or a media Stop key).
  7)
    position=-1
    duration=-1
    if [[ -n "$NIGHTSCREEN_CLOSE_FILE" && -s "$NIGHTSCREEN_CLOSE_FILE" ]]; then
      read -r position duration <"$NIGHTSCREEN_CLOSE_FILE" || true
    fi
    [[ "$position" =~ ^-?[0-9]+$ ]] || position=-1
    [[ "$duration" =~ ^-?[0-9]+$ ]] || duration=-1
    tell "{\"action\":\"closed\",\"position\":${position},\"duration\":${duration}}"
    ;;
  # Stopped from outside: 4 is Nightscreen (or a signal) asking mpv to quit;
  # 129, 130, 137 and 143 are SIGHUP, SIGINT, SIGKILL and SIGTERM. Nothing to report.
  4 | 129 | 130 | 137 | 143) ;;
  # Anything else means mpv couldn't play the stream (1-3: couldn't start or
  # open it). Report it, or the screen stays empty until the episode's time is up.
  *) tell "{\"action\":\"failed\",\"code\":${code}}" ;;
esac

exit "$code"
