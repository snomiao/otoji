#!/usr/bin/env bash
# macOS, Linux (including WSL) and other Unix systems with Bash 3.2+, per-user only. Preview with: curl -fsSL .../setup.sh | bash -s -- --dry-run
# ASR runs in the browser. Installation never opens a microphone or downloads weights.

otoji_install() (
  set -euo pipefail
  umask 077
  fail() { printf 'Otoji: %s\n' "$*" >&2; exit 1; }
  fetch() {
    curl -qfsSL --proto '=https' --proto-redir '=https' --retry 2 \
      --connect-timeout 20 --max-time 300 --output "$2" "$1" || fail "Download failed: $1"
    [[ -s $2 ]] || fail "Empty download: $1"
  }
  export PATH="$HOME/.cargo/bin:$PATH"
  export OTOJI_HOME="${OTOJI_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/otoji}"
  export OTOJI_PORT="${OTOJI_PORT:-17860}"
  rev=${OTOJI_REV:-4f296f7855fa0144d836c4f890160d8d8d15c5a2}
  remote=${OTOJI_REMOTE:-https://example.invalid/otoji/}
  dry=${OTOJI_DRY_RUN:-0}
  start=1
  for arg in "$@"; do
    case $arg in
      --dry-run) dry=1 ;;
      --no-start) start=0 ;;
      --help|-h) echo 'Usage: bash setup.sh [--dry-run] [--no-start]'; exit 0 ;;
      *) fail "Unknown argument: $arg" ;;
    esac
  done
  [[ $rev =~ ^[a-f0-9]{40}$ ]] || fail 'OTOJI_REV must be a full lowercase Git commit hash'
  [[ $OTOJI_HOME == /* && $OTOJI_HOME != / ]] || fail 'OTOJI_HOME must be an absolute directory'
  [[ $OTOJI_PORT =~ ^[1-9][0-9]{0,4}$ ]] && (( OTOJI_PORT <= 65535 )) || fail 'Invalid OTOJI_PORT'
  [[ $remote =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?(/[a-zA-Z0-9._/-]*)?$ ]] || fail 'Expected HTTPS service URL without credentials, query or fragment'
  home=$OTOJI_HOME
  bin=$home/bin
  release=$home/releases/$rev
  url="http://127.0.0.1:$OTOJI_PORT/"
  printf 'Otoji %s\nInstall directory: %s\nLocal dashboard: %s\n' "$rev" "$home" "$url"
  if [[ $dry == 1 ]]; then
    echo 'Dry run. Download pinned source and the browser dashboard. Build otoji-server and otoji-connect with Rust and Cargo. Requires curl, tar and a native linker.'
    [[ $start == 0 ]] || echo 'Start or reuse the loopback dashboard and check remote availability. No audio is sent.'
    exit 0
  fi
  if [[ ! -f $home/remote-url && $remote == https://example.invalid/* ]]; then
    fail 'Set OTOJI_REMOTE to your HTTPS Otoji service URL'
  fi
  for cmd in curl tar mktemp nohup grep mv ln readlink dd; do
    command -v "$cmd" >/dev/null || fail "Missing command: $cmd"
  done
  mkdir -p "$home"
  [[ -O $home && ! -L $home ]] || fail 'Use a private directory owned by your user'
  mkdir -p "$home/releases"
  mkdir "$home/install.lock" 2>/dev/null || fail "Installation in progress or stale lock: $home/install.lock"
  stage=
  cleanup() {
    if [[ $stage == "$home"/.install.* ]]; then rm -rf "$stage"; fi
    rmdir "$home/install.lock"
  }
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  stage=$(mktemp -d "$home/.install.XXXXXXXX")
  if [[ ! -f $release/complete ]]; then
    for cmd in cargo rustc cc; do
      command -v "$cmd" >/dev/null || fail "Missing $cmd. Install Rust (https://rustup.rs/) and a C toolchain, then rerun."
    done
    fetch "https://codeload.github.com/snomiao/otoji/tar.gz/$rev" "$stage/source.tar.gz"
    top="otoji-$rev/tab-dictation"
    tar -xzf "$stage/source.tar.gz" -C "$stage" "$top/connector" "$top/local-server"
    src=$stage/$top
    out=$stage/release
    mkdir -p "$out/bin" "$out/site"
    for component in local-server connector; do
      [[ -f $src/$component/Cargo.lock ]] || fail "Missing lock file in $component"
      cargo build --release --locked --jobs 1 --manifest-path "$src/$component/Cargo.toml" --target-dir "$stage/target"
    done
    # The pinned release may predate the optional BYOK transport.
    if [[ -x $stage/target/release/otoji-live-relay ]]; then
      mv "$stage/target/release/otoji-live-relay" "$out/bin/otoji-live-relay"
    fi
    for name in otoji-server otoji-connect; do
      [[ -x $stage/target/release/$name ]] || fail "Missing Rust binary $name"
      mv "$stage/target/release/$name" "$out/bin/$name"
    done
    echo 'Downloading the browser dashboard…'
    while IFS= read -r name || [[ -n $name ]]; do
      [[ $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || fail 'Invalid dashboard asset name'
      case $name in
        index.html) asset=https://otoji.org/dictation/ ;;
        dictation-sw.js) asset=https://otoji.org/dictation-sw.js ;;
        *) asset="https://otoji.org/dictation/$name" ;;
      esac
      fetch "$asset" "$out/site/$name"
      if [[ $name != index.html ]] && dd if="$out/site/$name" bs=40 count=1 2>/dev/null | LC_ALL=C grep -iq '^<!doctype html'; then
        fail "HTML returned for $name"
      fi
    done < "$src/local-server/assets.txt"
    grep -q 'data-browser="true"' "$out/site/index.html" || fail 'Missing browser dashboard'
    [[ -s $out/site/app.js && -s $out/site/worker.js ]] || fail 'Incomplete dashboard'
    touch "$out/complete"
    mv "$out" "$release"
  fi
  # One atomic link switch publishes the site and both binaries together.
  for name in bin site; do
    if [[ ! -L $home/$name && ! -e $home/$name ]]; then ln -s "current/$name" "$home/$name"; fi
    [[ -L $home/$name && $(readlink "$home/$name") == "current/$name" ]] || fail "Refusing to replace existing $home/$name"
  done
  if [[ ! -f $home/remote-url ]]; then
    printf '%s\n' "$remote" > "$stage/remote-url"
    chmod 600 "$stage/remote-url"
    ln "$stage/remote-url" "$home/remote-url"
  fi
  [[ ! -e $home/current || -L $home/current ]] || fail 'Refusing to replace an existing current directory'
  ln -s "releases/$rev" "$stage/current"
  "$release/bin/otoji-server" publish "$stage/current" "$home/current"
  if [[ $start == 1 ]]; then
    if "$bin/otoji-server" status >/dev/null 2>&1; then
      echo 'Reusing the running server.'
    else
      nohup "$bin/otoji-server" run </dev/null >>"$home/server.log" 2>&1 &
      pid=$!
      for ((i=0; i<10; i++)); do
        kill -0 "$pid" 2>/dev/null || break
        "$bin/otoji-server" status >/dev/null 2>&1 && break
        sleep 1
      done
      "$bin/otoji-server" status || fail "Server did not start. Check $home/server.log"
      printf '%s\n' "$pid" > "$home/server.pid"
    fi
    "$bin/otoji-connect" status || echo 'The remote service is offline or unreachable. Local dictation is still available.' >&2
  fi
  printf 'Commands:\n  %q status\n  %q run\n  %q open\n' "$bin/otoji-server" "$bin/otoji-server" "$bin/otoji-connect"
  printf 'To explicitly send a recording to the configured remote service:\n  %q transcribe file.wav\n' "$bin/otoji-connect"
)

otoji_install "$@"
