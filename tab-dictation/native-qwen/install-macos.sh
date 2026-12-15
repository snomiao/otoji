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
model="$root/models/qwen3-asr-0.6b"
label=org.otoji.native-qwen
agent="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  echo 'Already running. Stop it before replacing the installed decoder.' >&2
  exit 1
fi
mkdir -p "$model"
revision=5eb144179a02acc5e5ba31e748d22b0cf3e303b0
fetch() {
  dest="$model/$1"
  source="$dest"
  if [ ! -f "$dest" ]; then
    source="$dest.part"
    curl --fail --location --proto '=https' --retry 2 -o "$source" \
      "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/$revision/$1"
  fi
  echo "$2  $source" | shasum -a 256 -c -
  [ "$dest" = "$source" ] || mv "$source" "$dest"
}
fetch config.json 76d3ae4601ce939830b2517f4a6cadb86cc51316c3900af6b020b051c21a478c
fetch tokenizer_config.json 4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c
fetch merges.txt 8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5
fetch vocab.json ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910
fetch model.safetensors 79d6cbd4c98c7bbffe9db2edac07f56cd6637d0d5944b27f6c2b8353840323ea
cargo build --release --locked -j 3
install -m 700 target/release/otoji-native-qwen "$root/otoji-native-qwen"
plutil -create xml1 "$agent"
plutil -insert Label -string "$label" "$agent"
plutil -insert ProgramArguments -array "$agent"
plutil -insert ProgramArguments.0 -string "$root/otoji-native-qwen" "$agent"
plutil -insert ProgramArguments.1 -string "$model" "$agent"
plutil -insert ProgramArguments.2 -string "$origin" "$agent"
plutil -insert RunAtLoad -bool true "$agent"
plutil -insert StandardErrorPath -string "$root/native-qwen.log" "$agent"
plutil -lint "$agent"
launchctl bootstrap "$domain" "$agent"
curl --fail --silent --show-error --retry-connrefused --retry 4 --max-time 45 -H "Origin: $origin" http://127.0.0.1:17869/health
