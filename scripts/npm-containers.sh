#!/usr/bin/env bash
# Installs the packed npm `otoji` (npm-dist, as rustify's pack.mjs writes it)
# with npm inside containers that have node and none of what the full binary
# needs, and checks who answers there:
#
#   bookworm-slim  Debian 12 without ALSA (libasound2) or OpenSSL 3
#   bullseye-slim  Debian 11: glibc 2.31 and GCC 10's libstdc++
#   alpine         musl
#
# In each, `otoji node`, `otoji gdoc` and the bridge's command lines must
# reach cli/otoji-node.mjs through the front binary (front/), with node only.
# A native command must fail, said by the front or by the dynamic loader, and
# on bookworm, once libasound2 and libssl3 are installed, `otoji --version`
# must be the full binary's answer.
#
#   scripts/npm-containers.sh <npm-dist> <rustify's templates/npm> [image…]
#
# Runs the containers with the host's network: they install from a throwaway
# registry (rustify's registry.mjs) on 127.0.0.1. Needs docker and node.
set -euo pipefail

dist=$(cd "$1" && pwd)
templates=$(cd "$2" && pwd)
shift 2
images=("$@")
if [ ${#images[@]} -eq 0 ]; then
  images=(node:22-bookworm-slim node:22-bullseye-slim node:22-alpine)
fi
version=$(node -p 'require(process.argv[1]).version' "$dist/publish.json")

work=$(mktemp -d)
registry_pid=""
cleanup() {
  if [ -n "$registry_pid" ]; then kill "$registry_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

node "$templates/registry.mjs" "$work/registry" > "$work/url" &
registry_pid=$!
for _ in $(seq 100); do
  [ -s "$work/url" ] && break
  sleep 0.1
done
url=$(head -n 1 "$work/url")
[ -n "$url" ] || { echo "the local registry did not start" >&2; exit 1; }
printf '//%s/:_authToken=smoke\n' "${url#http://}" > "$work/npmrc"
NPM_CONFIG_USERCONFIG="$work/npmrc" node "$templates/pack.mjs" publish --out "$dist" --registry "$url"

# What runs inside each container (POSIX sh: alpine has no bash).
read -r -d '' inside <<'SH' || true
fail=0
# check <exit code> <text the output must hold> <command…>
check() {
  want=$1 text=$2
  shift 2
  out=$("$@" </dev/null 2>&1)
  got=$?
  printf '$ %s   (exit %s)\n' "$*" "$got"
  printf '%s\n' "$out" | sed 's/^/    /'
  if [ "$got" != "$want" ]; then echo "  FAIL: exit $got, not $want"; fail=1; fi
  case "$out" in
    *"$text"*) ;;
    *) echo "  FAIL: the output does not say '$text'"; fail=1 ;;
  esac
}
# (os-release sets VERSION, among others: the version under test is OTOJI_VERSION.)
. /etc/os-release
echo "== $PRETTY_NAME, $(uname -m), node $(node --version), bun: $(command -v bun || echo none)"
npm i -g "otoji@$OTOJI_VERSION" --registry "$REGISTRY" --no-audit --no-fund > /tmp/install.log 2>&1 || {
  cat /tmp/install.log
  echo "  FAIL: npm i -g otoji@$OTOJI_VERSION"
  exit 1
}
root="$(npm root -g)/otoji"
arch=$(node -p 'process.arch')
platform="$root/node_modules/otoji-linux-$arch"
[ -f "$platform/bin/otoji" ] && [ -f "$platform/bin/otoji-full" ] || { echo "  FAIL: no otoji-linux-$arch with bin/otoji and bin/otoji-full in $root"; ls -R "$root" | head -40; exit 1; }
echo "installed: $(ls "$platform/bin" | tr '\n' ' ')"

# The JavaScript's command lines, node only.
check 2 "usage: otoji node <host/room/nodeId> [-d]" otoji node --help
# That first run made the command the front binary itself (the launcher
# links the platform package's bin/otoji over itself).
head4=$(head -c 4 "$root/rustify/otoji" | od -An -tx1 | tr -d ' \n')
if [ "$head4" = 7f454c46 ]; then echo "the otoji command is now the front binary"; else echo "  FAIL: $root/rustify/otoji is not a binary after the first run"; fail=1; fi
check 2 "usage: otoji node <host/room/nodeId> [-d]" otoji node
check 2 "usage: otoji node <host/room/nodeId> [-d]" otoji
check 2 "usage: otoji node <host/room/nodeId> [-d]" otoji -d
check 1 "ENOENT" otoji gdoc --chrome ./no-such-chrome
check 2 "rustify: handed back to the JavaScript" env RUSTIFY_HANDBACK_TRACE=1 otoji node --help

# A native command: the full binary cannot start here.
case "$ID" in
  alpine)
    # No glibc loader: the exec fails, and the front says why.
    check 127 "glibc 2.34" otoji --version
    ;;
  debian)
    if [ "$VERSION_ID" != 12 ]; then
      # The dynamic loader stops it (no libasound.so.2; glibc 2.31).
      check 127 "error while loading shared libraries" otoji --version
    else
      # The dynamic loader stops it: no libasound.so.2. With it, it starts.
      check 127 "libasound.so.2" otoji --version
      echo "-- installing libasound2 and libssl3"
      apt-get update -qq > /dev/null && apt-get install -y -qq --no-install-recommends libasound2 libssl3 > /dev/null
      check 0 "otoji $OTOJI_VERSION (built" otoji --version
      check 0 "Capture from an input device" otoji listen --help
      check 2 "usage: otoji node <host/room/nodeId> [-d]" otoji node --help
    fi
    ;;
  *)
    check 127 "otoji" otoji --version
    ;;
esac
exit $fail
SH

status=0
for image in "${images[@]}"; do
  echo
  echo "=== $image"
  docker run --rm --network host \
    -e OTOJI_VERSION="$version" -e REGISTRY="$url" \
    -e OTOJI_SIGNAL=ws://192.0.2.1:9 \
    "$image" sh -c "$inside" || { echo "FAILED: $image"; status=1; }
done
exit $status
