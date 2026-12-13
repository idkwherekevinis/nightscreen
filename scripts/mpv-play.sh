#!/usr/bin/env bash
# Launch mpv, then tell Nightscreen to advance when playback ends (show hop ready).
set -uo pipefail

PORT="${NIGHTSCREEN_PORT:-3847}"
URL="http://127.0.0.1:${PORT}/api/tv"

mpv "$@"
code=$?

# Only auto-advance on clean end-of-file (not kill/stop).
if [[ "$code" -eq 0 ]]; then
  curl -fsS --max-time 8 -X POST "$URL" \
    -H 'Content-Type: application/json' \
    -d '{"action":"ended"}' >/dev/null 2>&1 || true
fi

exit "$code"
