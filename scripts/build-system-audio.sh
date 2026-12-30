#!/bin/bash
# Compile only; do not install, start, grant access, or change audio devices.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-$ROOT/target/release/otoji-system-audio}"
ARCH="$(uname -m)"
mkdir -p "$(dirname "$DEST")"
xcrun swiftc -O -parse-as-library -target "$ARCH-apple-macos13.0" \
  -module-cache-path "${TMPDIR:-/tmp}/otoji-system-audio-swift-cache" \
  "$ROOT/macos/system-audio/main.swift" -o "$DEST"
echo "compiled: $DEST (not started)"
