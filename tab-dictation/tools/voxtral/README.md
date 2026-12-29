# Voxtral Mini 4B Realtime on Apple Silicon

This is an isolated benchmark for Otoji's public speech samples. It does not install a connector, open a microphone, publish a port, or make Voxtral selectable in the ASR matrix.

## Trial result · 2026-12-17 UTC

**Blocked before inference by macOS memory pressure.** Cold load time, first draft, cadence, end-to-final delay, compute rate, recognition accuracy and transcripts are all unmeasured. Re-run on an idle machine before recommending this model.

The target was an Apple M5 Max with 36 GiB unified memory on macOS 27.0.1. Checks found no Voxtral executable in the command path or weights in the usual caches. A temporary build of the pinned runtime and Rust driver succeeded with rustc 1.99.0. Both official artifact hashes matched, including the 8,859,462,744-byte consolidated checkpoint. All eleven remote PCM files matched the [Chrome-decoded fixture hashes](clips.json). The Rust UTF-8 draft test passed on the Mac, and four Node scoring and validation tests passed with simulated timings. These checks do not demonstrate recognition.

| UTC | Darwin pressure | `memory_pressure -Q` free | Wired | Swap used |
| --- | --- | ---: | ---: | ---: |
| 04:34:30 | not sampled | 70% | 5.43 GiB | 29.97 GiB |
| 04:48:27 | 2 · warning | 11% | 24.86 GiB | 36.30 GiB |
| 04:49:20 | 2 · warning | 15% | 22.08 GiB | 35.17 GiB |

These are system-wide snapshots before inference. The free percentage is the tool's reported metric, not a directly allocatable GPU budget. No Otoji trial process remained active. The disposable Mac workspace and downloaded weights were removed. The driver was never asked to allocate the model while the system reported pressure.

## Runtime selection

- [Mistral's Voxtral Mini 4B Realtime 2602](https://huggingface.co/mistralai/Voxtral-Mini-4B-Realtime-2602) uses Apache-2.0 BF16 weights. Mistral recommends a 480 ms transcription delay. Its ≥16 GB GPU guidance concerns vLLM. Apple's CPU and GPU share memory, so available headroom matters separately.
- [voxtral.c at 134d366](https://github.com/antirez/voxtral.c/tree/134d366c24d20c64b614a3dcc8bda2a6922d077d) is an MIT community implementation with a [stateful streaming API](https://github.com/antirez/voxtral.c/blob/134d366c24d20c64b614a3dcc8bda2a6922d077d/voxtral.h). The Rust driver links the Apple Metal/MPS objects directly. This allows timing the feed and final flush independently, reusing one model, and checking Metal availability. [The backend](https://github.com/antirez/voxtral.c/blob/134d366c24d20c64b614a3dcc8bda2a6922d077d/voxtral_metal.m) builds FP16 GPU caches from the BF16 checkpoint. The benchmark does not claim every operation runs in BF16 or on the GPU.
- Other candidates include the [Rust Burn/wgpu implementation](https://github.com/TrevorS/voxtral-mini-realtime-rs) and [4-bit MLX conversion](https://huggingface.co/mlx-community/Voxtral-Mini-4B-Realtime-2602-4bit). Neither was measured. Their artifact formats, quantization and results are independent.

## Reproduce

Use a fresh temporary directory on an arm64 Mac with Xcode command line tools, Git, Rust 1.85+, Node 22+, Chrome and this workspace's installed Playwright dependency. Run from `tab-dictation/`. Check memory pressure, swap activity and free disk before downloading **8.86 GB** of public model data. The runner checks for normal Darwin memory pressure before loading and every 500 ms throughout loading and playback. Warning or critical pressure terminates the trial with exit code 75. Verify dependencies before building third-party code.

```bash
set -eu
memory_pressure -Q
sysctl vm.swapusage kern.memorystatus_vm_pressure_level
df -h /tmp
tools="$PWD/tools/voxtral"
trial=$(mktemp -d /tmp/otoji-voxtral.XXXXXX)
node --test "$tools/benchmark.test.mjs"
node "$tools/benchmark.mjs" prepare "$trial/clips"
cd "$trial"
rustc --edition=2021 --test "$tools/measure.rs" -o measure-tests
./measure-tests
git clone --filter=blob:none --no-checkout https://github.com/antirez/voxtral.c.git src
git -C src checkout --detach 134d366c24d20c64b614a3dcc8bda2a6922d077d
sh "$tools/build.sh" src
mkdir model
url=https://huggingface.co/mistralai/Voxtral-Mini-4B-Realtime-2602/resolve/8160ae27f7475eb76809dc4ac296817a05fc60e8
for name in tekken.json consolidated.safetensors; do
  curl -fsSL --proto '=https' --retry 2 "$url/$name" -o "model/$name"
done
shasum -a 256 -c <<'SUMS'
8434af1d39eba99f0ef46cf1450bf1a63fa941a26933a1ef5dbbf4adf0d00e44  model/tekken.json
263f178fe752c90a2ae58f037a95ed092db8b14768b0978b8c48f66979c8345d  model/consolidated.safetensors
SUMS
/usr/bin/time -l ./voxtral-measure model clips/*.s16le >timings.tsv 2>resources.txt
node "$tools/benchmark.mjs" score clips timings.tsv >results.json
printf 'Results in %s\n' "$trial"
```

The model revision and SHA-256 hashes come from [Mistral's artifact manifest](https://huggingface.co/api/models/mistralai/Voxtral-Mini-4B-Realtime-2602/revision/8160ae27f7475eb76809dc4ac296817a05fc60e8?blobs=true). Only `consolidated.safetensors` and `tekken.json` are needed. After saving the report, remove the disposable trial directory including the weights. A split run can prepare and score on another computer. Transfer only the eleven public PCM files to the Mac and verify their digests against `clips.json` before inference.

## Inputs and measurements

[Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd), Conneau et al. (2022), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [dashboard fixture](../../public/benchmark-audio.js) identifies each validation row and contains volume-normalized MP3 excerpts and reference transcripts. Offline Chrome decodes these to 16 kHz mono signed PCM16. Cases 00–07 are the eight human clips. Cases 08–10 concatenate 00+02, 00+01+04 and all eight in order. No silence is inserted. These joins test language and speaker switches across recordings, not natural within-sentence code-switching.

Each clip has fresh stream state. Input is paced at 20 ms including the final short frame. The encoder processing interval is 200 ms with the library's default 480 ms transcription delay and continuous streaming. The score command uses the same [dashboard metrics](../../public/latency.js). No reference text enters the model.

| Field | Interpretation |
| --- | --- |
| `coldLoadMs` | First process initialization of Metal and model weights including cache preparation. The OS file cache may be warm after hash verification. |
| `metalWeightCacheBytes` | Library weight-cache counter at load. Excludes other allocations. Never add this to resident memory on a unified-memory Mac. |
| `streamSetupMs` | Per-clip tokenizer and stream initialization, before playback. |
| `firstDraftMs`, `changedDraftMs`, `medianGapMs` | Time from the first sample to complete, nonempty UTF-8 text and subsequent visible changes. Token bursts during one feed count once. Final-only output has no draft. Fewer than two drafts gives a null cadence. |
| `finalDelayMs` | Time from the scheduled last sample to the final drained token, including backlog and flush. Clip boundaries are proxies for speech boundaries. No VAD, polish or editor overhead. |
| `computeRealtimeX` | Audio duration divided by wall time spent feeding, draining and flushing, excluding pacing sleeps and model or stream setup. |
| `raw`, `rawAccuracy`, `normalizedAccuracy` | Exact concatenated token text, dashboard character accuracy, and its number/script-normalized variant. Both scores ignore punctuation, whitespace and case. Only Chinese-labeled clips apply the dashboard's Chinese character folding. Mixed-language joins keep script differences to avoid folding Japanese kanji. Values are fractions, not word error rates. |

The score command rejects incomplete runs, mismatched clip identities, PCM hash changes, invalid timestamps and missing Metal weight-cache data. Keep raw transcripts only for these public test fixtures.
