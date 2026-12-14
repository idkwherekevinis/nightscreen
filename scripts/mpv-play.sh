#!/usr/bin/env bash
# Launch mpv, then tell Nightscreen to advance when playback ends (show hop ready).
set -uo pipefail

PORT="${NIGHTSCREEN_PORT:-3847}"
URL="http://127.0.0.1:${PORT}/api/tv"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOKEN_FILE="${ROOT}/data/.internal-token"

mpv "$@"
code=$?

# Only auto-advance on clean end-of-file (not kill/stop).
if [[ "$code" -eq 0 ]]; then
  token_header=()
  # Lets this callback through when the app has a PIN set (NIGHTSCREEN_PIN).
  if [[ -r "$TOKEN_FILE" ]]; then
    token_header=(-H "X-Nightscreen-Token: $(tr -d '[:space:]' <"$TOKEN_FILE")")
  fi
  curl -fsS --max-time 8 -X POST "$URL" \
    -H 'Content-Type: application/json' \
    "${token_header[@]}" \
    -d '{"action":"ended"}' >/dev/null 2>&1 || true
fi

exit "$code"
