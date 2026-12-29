#!/bin/sh
# Usage: sh tools/voxtral/build.sh /path/to/disposable/voxtral.c
set -eu
test "$(uname -sm)" = "Darwin arm64" || { echo "Apple Silicon required" >&2; exit 1; }
src=$(cd "$1" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
test "$(git -C "$src" rev-parse HEAD)" = 134d366c24d20c64b614a3dcc8bda2a6922d077d
git -C "$src" diff --quiet HEAD
make -C "$src" mps
set -- --edition=2021 -O "$here/measure.rs" -o ./voxtral-measure
for object in "$src"/voxtral*.mps.o "$src"/voxtral_metal.o; do
    case "$object" in */voxtral_mic_macos.mps.o) continue;; esac
    set -- "$@" -C "link-arg=$object"
done
for framework in Accelerate Metal MetalPerformanceShaders MetalPerformanceShadersGraph Foundation CoreFoundation; do
    set -- "$@" -l "framework=$framework"
done
rustc "$@"
