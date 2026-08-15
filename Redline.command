#!/bin/sh
# Double-click this file in Finder to start redline.
# (macOS runs .command files in Terminal; everything it does is in start.sh.)
exec "$(cd -- "$(dirname -- "$0")" && pwd)/start.sh" "$@"
