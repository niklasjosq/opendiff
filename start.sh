#!/bin/sh
# redline — clone and run.
#
#   ./start.sh              serve this folder on localhost and open the app
#   ./start.sh --no-browser just serve (prints the URL)
#   PORT=9000 ./start.sh    start looking for a free port at 9000
#
# Everything runs on your machine. The server binds to 127.0.0.1, so nothing
# is reachable from the network, and the app itself never makes a request
# beyond the files in this folder.
#
# Works on macOS and Linux with either python3 or node — no install step.

set -eu

ROOT=$(cd -- "$(dirname -- "$0")" && pwd)
OPEN_BROWSER=1

for arg in "$@"; do
  case "$arg" in
    --no-browser|-n) OPEN_BROWSER=0 ;;
    --help|-h)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *)
      echo "redline: unknown option '$arg' (try --help)" >&2
      exit 2 ;;
  esac
done

# ── pick a runtime ────────────────────────────────────────────────────────────
if command -v python3 >/dev/null 2>&1; then
  set -- python3 "$ROOT/scripts/serve.py" --root "$ROOT" --quiet
elif command -v node >/dev/null 2>&1; then
  set -- node "$ROOT/scripts/serve.mjs" --root "$ROOT" --quiet
else
  cat >&2 <<'EOF'
redline: needs python3 or node to serve the files locally, and found neither.

  macOS   xcode-select --install     (ships python3)
  Debian  sudo apt install python3
  or install Node from https://nodejs.org

Opening index.html directly with file:// does not work: browsers refuse to
load ES modules and web workers from file URLs.
EOF
  exit 1
fi

# ── start the server ──────────────────────────────────────────────────────────
LOG=$(mktemp -t redline.XXXXXX)
"$@" >"$LOG" 2>>"$LOG" &
SERVER_PID=$!

cleanup() {
  [ -n "${SERVER_PID:-}" ] && kill "$SERVER_PID" 2>/dev/null || true
  rm -f "$LOG"
}
trap cleanup EXIT INT TERM

PORT=""
i=0
while [ "$i" -lt 200 ]; do
  PORT=$(sed -n 's/^REDLINE_PORT=//p' "$LOG" 2>/dev/null | head -n 1)
  [ -n "$PORT" ] && break
  kill -0 "$SERVER_PID" 2>/dev/null || break
  sleep 0.1
  i=$((i + 1))
done

if [ -z "$PORT" ]; then
  echo "redline: the local server did not start." >&2
  cat "$LOG" >&2
  exit 1
fi

URL="http://127.0.0.1:$PORT/"

# ── open a browser ────────────────────────────────────────────────────────────
# An app-mode window (no tabs, no address bar) makes this feel like a desktop
# app; Chrome, Edge, Brave and Chromium all support --app=. Anything else gets
# the default browser.
open_app_mode() {
  case "$(uname -s)" in
    Darwin)
      for app in "Google Chrome" "Brave Browser" "Microsoft Edge" "Chromium"; do
        if [ -d "/Applications/$app.app" ] || [ -d "$HOME/Applications/$app.app" ]; then
          open -na "$app" --args --app="$URL" --new-window >/dev/null 2>&1 && return 0
        fi
      done
      ;;
    Linux)
      for bin in google-chrome google-chrome-stable chromium chromium-browser brave-browser microsoft-edge; do
        if command -v "$bin" >/dev/null 2>&1; then
          "$bin" --app="$URL" >/dev/null 2>&1 &
          return 0
        fi
      done
      ;;
  esac
  return 1
}

open_default() {
  case "$(uname -s)" in
    Darwin) open "$URL" >/dev/null 2>&1 ;;
    *) command -v xdg-open >/dev/null 2>&1 && xdg-open "$URL" >/dev/null 2>&1 ;;
  esac
}

echo "redline is running at $URL"
echo "Press Ctrl-C to stop."

if [ "$OPEN_BROWSER" -eq 1 ]; then
  open_app_mode || open_default || echo "Open $URL in your browser."
fi

wait "$SERVER_PID"
