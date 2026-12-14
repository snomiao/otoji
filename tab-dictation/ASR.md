# Browser speech recognition

The dashboard prefers [Qwen3-ASR 0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B)
on WebGPU with shader-f16 and native Float16Array. Both draft and final jobs
stay in one worker. Choosing SenseVoice Small skips the GPU probe and Qwen
download. Cancellation never starts a fallback. If startup fails in Auto mode the dashboard
terminates the worker before trying SenseVoice Small in a fresh one. Once the
microphone opens, a failure stops recognition. No audio is replayed.

## Model selection

* [Kaption export](https://huggingface.co/kaptionai/qwen3-asr-web/tree/bdd2056418e91a341c4a4915472e1aafc8e09ede)
  (Apache-2.0). The int4/fp16 encoder and GQA graph come from Kaption.
  The decoder weights, token embedding and tokenizer match the hashes in
  [the upstream ONNX export](https://huggingface.co/jiangzhuo9357/Qwen3-ASR-0.6B-ONNX/tree/4a01b95fafe2c9e3af77e33c18bbb7de349c62f6).
  The worker verifies all eight assets against pinned SHA-256 values on
  download and cache reads. The model stays on Hugging Face. The Qwen
  runtime is pinned separately because ONNX Runtime Web 1.27 rejects this
  decoder's 16-input GroupQueryAttention nodes.
* [SubtitleKing 1.7B](https://huggingface.co/subtitleking/qwen3-asr-1.7b-onnx/tree/c777781bb694c71f85a422df5b4850bc141667fa)
  (Apache-2.0). The three external tensors alone total 1.91 GB.
  The test GPU had about 1 GiB free before loading. We reviewed metadata
  and did not load this export or measure its accuracy.
* [Cohere Transcribe 2 Nano ONNX](https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX/tree/772ddbc4c50b683b944afd58dc48e1bbc9040797)
  (Apache-2.0) is another multilingual candidate. The converter reports
  Node CPU validation. Browser performance remains unverified here.

## Local comparison

One headless Chrome run per model on Windows with an RTX 4060 Ti. Seven
synthetic clips from Windows voices (David, Zira, Huihui and Haruka), 3.1–4.6
seconds each, plus a repeat of the first English clip. Model and runtime
files came from loopback. The worker received mono 16 kHz samples. Timings
cover posting a final job through receiving its text, before vocabulary
restoration. These measurements exclude microphone endpoint detection.

| Measurement | Qwen3-ASR | SenseVoice |
| --- | ---: | ---: |
| Approximate model download | 595 MiB | 228 MiB |
| Local preparation | 34.3 s | 11.8 s |
| First English decode | 1296 ms | 802 ms |
| Median of next seven decodes | 560 ms | 904 ms |
| Observed Chrome working set, start to peak | 489 to 2166 MiB | 487 to 1771 MiB |

Working set sums the browser process IDs captured before inference, sampled
every 500 ms. Shared pages may be counted twice and later processes missed.
These figures do not measure dedicated GPU memory. Startup varies with
machine load. The test is too small for a general accuracy ranking.

Both models recovered the English report to Alice, the Shanghai meeting,
the Tokyo station meeting, the English GitHub/Microsoft Teams/Chrome phrase
and the Japanese Tanaka/Sato/Kyoto University phrase, allowing for numeric
formatting. Qwen preserved PostgreSQL and TypeScript in the deployment
phrase and GitHub and Microsoft Teams in mixed Mandarin/English. SenseVoice
missed those spellings. Both missed Kubernetes. Human speech, background
noise and accents need broader evaluation.

## Offline smoke check

Build the web app, install the tab-dictation test dependencies and set
`QWEN_DIR` to a directory containing the eight files named in
`browser/qwen.js`. Set `CHROME_PATH` if needed. From `tab-dictation`, run
`node tests/worker-smoke.mjs first.wav second.wav` with two distinct short
mono PCM16 16 kHz speech clips. The test redirects runtime and model requests
to local fixtures, blocks other origins and checks for distinct nonempty
transcripts. Inspect the output against the references. Unset `QWEN_DIR`
and set `SENSEVOICE_DIR` to run the same check with the lightweight model.
