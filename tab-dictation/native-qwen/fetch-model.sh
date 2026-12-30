#!/bin/sh
# Download official Qwen3-ASR weights (Apache-2.0). Quantization happens locally.
set -eu
umask 077
case "${1:-}" in
  0.6b)
    repo=Qwen/Qwen3-ASR-0.6B
    revision=5eb144179a02acc5e5ba31e748d22b0cf3e303b0
    config=76d3ae4601ce939830b2517f4a6cadb86cc51316c3900af6b020b051c21a478c
    ;;
  1.7b)
    repo=Qwen/Qwen3-ASR-1.7B
    revision=7278e1e70fe206f11671096ffdd38061171dd6e5
    config=2e74a751548b8ad7d7526d29365ad8144c345d8b412b1152d25dc6698452712f
    ;;
  *) echo 'Usage: sh fetch-model.sh 0.6b|1.7b' >&2; exit 2 ;;
esac

model="$HOME/.local/share/otoji/models/qwen3-asr-$1"
mkdir -p "$model"
cd "$model"
fetch() {
  if [ -f "$1" ]; then
    printf '%s  %s\n' "$2" "$1" | shasum -a 256 -c -
    return
  fi
  part=$(mktemp "./$1.part.XXXXXX")
  trap 'rm -f "$part"' EXIT
  curl --fail --location --proto '=https' --retry 2 -o "$part" \
    "https://huggingface.co/$repo/resolve/$revision/$1"
  printf '%s  %s\n' "$2" "$part" | shasum -a 256 -c -
  mv "$part" "$1"
  trap - EXIT
}

fetch config.json "$config"
fetch tokenizer_config.json 4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c
fetch merges.txt 8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5
fetch vocab.json ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910
if [ "$1" = 1.7b ]; then
  fetch model-00001-of-00002.safetensors a4cd1f1a04d90b757dc7f7dd26254e69a013b19e80efe590a83c6a3bde8608d6
  fetch model-00002-of-00002.safetensors 6e0b9d9e09e2e0238e7ef3cc8a484ab387e91b90f1900bedf88bc92d7929ccfc
  fetch model.safetensors.index.json f994739fe38e5210b9e3e8ce6c6307315e2ceac3cb630e7b7414d69dce520f60
else
  fetch model.safetensors 79d6cbd4c98c7bbffe9db2edac07f56cd6637d0d5944b27f6c2b8353840323ea
fi
