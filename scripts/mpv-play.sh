#!/usr/bin/env bash
# Launch mpv, then tell Nightscreen how it ended: at the end of the episode
# (play the next one) or closed by hand (stop TV mode and remember the spot).
set -uo pipefail

PORT="${NIGHTSCREEN_PORT:-3847}"
URL="http://127.0.0.1:${PORT}/api/tv"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOKEN_FILE="${NIGHTSCREEN_DATA_DIR:-${ROOT}/data}/.internal-token"

# mpv-nightscreen-close.lua writes "<position> <duration>" here when closed by hand.
NIGHTSCREEN_CLOSE_FILE="$(mktemp "${XDG_RUNTIME_DIR:-/tmp}/nightscreen-close.XXXXXX" 2>/dev/null \
  || mktemp "${TMPDIR:-/tmp}/nightscreen-close.XXXXXX" 2>/dev/null || true)"
export NIGHTSCREEN_CLOSE_FILE
cleanup() { [[ -n "$NIGHTSCREEN_CLOSE_FILE" ]] && rm -f "$NIGHTSCREEN_CLOSE_FILE"; }
trap cleanup EXIT

"${NIGHTSCREEN_MPV_BIN:-mpv}" "$@"
code=$?

tell() {
  local headers=(-H 'Content-Type: application/json')
  # Lets the callback through when the app has a PIN set (NIGHTSCREEN_PIN).
  if [[ -r "$TOKEN_FILE" ]]; then
    headers+=(-H "X-Nightscreen-Token: $(tr -d '[:space:]' <"$TOKEN_FILE")")
  fi
  curl -fsS --max-time 8 -X POST "$URL" "${headers[@]}" -d "$1" >/dev/null 2>&1 || true
}

case "$code" in
  # Reached the end of the file: on to the next episode.
  0) tell '{"action":"ended"}' ;;
  # Closed by hand (q or the window's close button).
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
  # Anything else, such as Nightscreen stopping mpv itself: nothing to report.
esac

exit "$code"
