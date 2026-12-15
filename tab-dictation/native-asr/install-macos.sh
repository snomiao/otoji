#!/bin/sh
# Run from native-asr/ with an explicit trusted dashboard origin.
set -eu
umask 077
[ "$(uname -sm)" = "Darwin arm64" ] || { echo 'Apple Silicon macOS required' >&2; exit 1; }
origin=${1:?Pass the dashboard HTTPS origin without a path}
printf '%s\n' "$origin" | grep -Eq '^https://[a-zA-Z0-9.-]+(:[0-9]+)?$' || exit 1
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
root="$HOME/.local/share/otoji"
mkdir -p "$root/models" "$HOME/Library/LaunchAgents"
model="$root/models/whisper.bin"
label=org.otoji.native-asr
agent="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  echo 'Already running. Stop it before replacing the installed decoder.' >&2
  exit 1
fi
if [ ! -f "$model" ]; then
  curl --fail --location --proto '=https' -o "$model.download" https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin
fi
source="$model"
[ -f "$model" ] || source="$model.download"
echo "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb  $source" | shasum -a 256 -c -
[ "$source" = "$model" ] || mv "$source" "$model"
cargo build --release --locked -j 3
install -m 700 target/release/otoji-native "$root/otoji-native"
plutil -create xml1 "$agent"
plutil -insert Label -string "$label" "$agent"
plutil -insert ProgramArguments -array "$agent"
plutil -insert ProgramArguments.0 -string "$root/otoji-native" "$agent"
plutil -insert ProgramArguments.1 -string "$model" "$agent"
plutil -insert ProgramArguments.2 -string "$origin" "$agent"
plutil -insert RunAtLoad -bool true "$agent"
plutil -insert StandardErrorPath -string "$root/native.log" "$agent"
plutil -lint "$agent"
launchctl bootstrap "$domain" "$agent"
curl --fail --silent --show-error --retry-connrefused --retry 4 --max-time 45 -H "Origin: $origin" http://127.0.0.1:17866/health
