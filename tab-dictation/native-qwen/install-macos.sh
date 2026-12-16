#!/bin/sh
# Run from native-qwen/ with an explicit trusted dashboard origin.
set -eu
umask 077
[ "$(uname -sm)" = "Darwin arm64" ] || { echo 'Apple Silicon macOS required' >&2; exit 1; }
origin=${1:?Pass the dashboard HTTPS origin without a path}
printf '%s\n' "$origin" | grep -Eq '^https://[a-zA-Z0-9.-]+(:[0-9]+)?$' || exit 1
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
root="$HOME/.local/share/otoji"
mkdir -p "$root/models" "$HOME/Library/LaunchAgents"
case "${2:-bf16}" in
  bf16) size=0.6b; suffix=; port=17869 ;;
  q4) size=0.6b; suffix=-q4; port=17870 ;;
  1.7b-q4) size=1.7b; suffix=-17-q4; port=17871 ;;
  *) echo 'Select bf16, q4 or 1.7b-q4' >&2; exit 2 ;;
esac
model="$root/models/qwen3-asr-$size"
label=org.otoji.native-qwen$suffix
agent="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  echo 'Already running. Stop it before replacing the installed decoder.' >&2
  exit 1
fi
sh ./fetch-model.sh "$size"
set -- --release --locked -j 2
if [ -n "$suffix" ]; then set -- "$@" --features q4; fi
cargo build "$@"
install -m 700 "${CARGO_TARGET_DIR:-target}/release/otoji-native-qwen" "$root/otoji-native-qwen$suffix"
plutil -create xml1 "$agent"
plutil -insert Label -string "$label" "$agent"
plutil -insert ProgramArguments -array "$agent"
plutil -insert ProgramArguments.0 -string "$root/otoji-native-qwen$suffix" "$agent"
plutil -insert ProgramArguments.1 -string "$model" "$agent"
plutil -insert ProgramArguments.2 -string "$origin" "$agent"
# Treat speech as latency-sensitive work even when the dashboard is in the background.
plutil -insert ProcessType -string Interactive "$agent"
plutil -insert RunAtLoad -bool true "$agent"
plutil -insert StandardErrorPath -string "$root/native-qwen$suffix.log" "$agent"
plutil -lint "$agent"
launchctl bootstrap "$domain" "$agent"
curl --fail --silent --show-error --retry-connrefused --retry 4 --max-time 45 -H "Origin: $origin" http://127.0.0.1:$port/health
