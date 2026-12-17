# Local MiniCPM-o audio duplex

**Experimental, off by default.** The adapter implements an audio-only WebSocket client with simulated tests. No model, gateway, local hardware, real microphone, or acoustic echo cancellation has been validated here. A connected local ASR service does not imply duplex support.

## Requirements

- OpenBMB's [MiniCPM-o 4.5 demo](https://github.com/OpenBMB/MiniCPM-o-Demo/blob/47709a9210dfd71afa76c058e017fc8c4db5c8d2/README.md) specifies Linux and an NVIDIA GPU with **more than 28 GB of VRAM** for the PyTorch deployment. Plan for one GPU per worker. The demo includes a gateway, a Python worker, and a model backend.
- The [model card](https://huggingface.co/openbmb/MiniCPM-o-4_5) lists a quantized C++ full-duplex **omnimodal** option with an M4 Max and at least 24 GB of RAM or NVIDIA hardware with at least 12 GB of VRAM. The 16 GB Mac threshold concerns half-duplex speech. Neither threshold verifies the audio-only gateway protocol on an arbitrary device.
- Treat Apple Silicon including Taku, Windows, CPU-only systems, other GPUs, and browser-only inference as unsupported for this adapter until this specific full-duplex protocol passes an end-to-end test. Existing Otoji Metal Qwen, Ollama, and ordinary ASR endpoints cannot substitute for this gateway.

## Privacy and setup

The adapter can open only `wss://127.0.0.1:17872/v1/realtime?mode=audio`. The port is an Otoji convention. The operator would need a trusted local TLS endpoint with a certificate valid for the loopback IP, origin restrictions, and a compatible local worker and backend. Allow that exact loopback origin in the page's WebSocket policy. Do not use a remote relay or disable TLS checks.

**Disable gateway recording before enabling the adapter.** At the pinned revision, [RecordingConfig](https://github.com/OpenBMB/MiniCPM-o-Demo/blob/47709a9210dfd71afa76c058e017fc8c4db5c8d2/config.py) enables recording by default with no default age or size limit. The [gateway](https://github.com/OpenBMB/MiniCPM-o-Demo/blob/47709a9210dfd71afa76c058e017fc8c4db5c8d2/gateway.py) can record both input and output frames. Set `recording.enabled` to `false` in the effective gateway configuration. Verify that the entire chain stays on the machine, works without external network access, and does not log or persist content. Loopback alone cannot establish these properties.

Only pass `enabled: true` following explicit consent for this session and confirmation of that setup. Never restore consent from storage. The browser module stores no recordings or captions, has no remote fallback, and does not capture a microphone, start a service or fetch models. An unavailable connector should leave ordinary local dictation available.

## Host contract

Import `openLocalDuplex` from `public/duplex.mjs`. Pass an already running `AudioContext`, a per-session `AbortSignal`, and synchronous callbacks. A disabled or previously aborted session returns `null`. The host owns the context and microphone.

```js
let human = false
let assistant = false
const updateReader = () => reading.activity(human || assistant)
const duplex = openLocalDuplex({
  enabled: confirmedLocalSession,
  context, signal,
  onPlayback(value) { assistant = value; updateReader() },
  onCaption(text) { captionElement.append(document.createTextNode(text)) },
  onState(phase, reason) { showStatus(phase, reason) }
})

function micFrame(pcm, verifiedNearEnd, readingAloud) {
  human = verifiedNearEnd
  updateReader()
  const pass = duplex?.capture({
    source: 'mic', pcm, nearEnd: human, reading: readingAloud
  })
  if (pass !== false) forwardToOrdinaryASR(pcm)
}
```

Use the same combined hold for every reader activity update. Read `duplex.ready` for the completed handshake and `duplex.playing` for assistant playback. Pass only live, mono 16 kHz `Int16Array` microphone frames of at most one second. Discard blocked frames before ordinary ASR, command detection, or input routing. Keep assistant captions in an ephemeral, display-only area excluded from reading and hotword extraction. Do not route model output as user dictation.

Use headphones and an echo-cancelled capture path. An independent, reliable near-end speech signal is necessary to distinguish a human interruption from speaker leakage. Raw microphone energy alone is unsafe. If that signal is unavailable, leave the feature disabled. The adapter mutes playback, other reading, and a 250 ms echo tail on the microphone path, sending silence to keep the assistant clock moving. Verified near-end speech overrides this guard. `activity(true)` can interrupt immediately between frames. On microphone stop, opt-out, profile handoff, or hot replacement, abort the signal or call `stop()`. Never share a session between profiles.

## Streaming behavior

The [audio protocol](https://github.com/OpenBMB/MiniCPM-o-Demo/blob/47709a9210dfd71afa76c058e017fc8c4db5c8d2/docs-app/content/docs/en/realtime-api/audio.md) uses a queue handshake followed by session initialization. The client sends one second of base64 little-endian float32 PCM per input message. Audio replies are 24 kHz mono float32. Captions and audio arrive independently. The adapter requires response IDs on text and audio deltas.

An interruption immediately stops assistant audio and clears its pending chunks. The next input requests listening. The client discards the interrupted response IDs and waits for a listen boundary before accepting new output. The independent reading queue resumes once both holds clear. The adapter bounds pending playback at ten chunks and closes on overflow, malformed samples, backpressure, 30 seconds without initialization, or a 600-second session limit. It does not automatically reconnect.

Run `node --test tests/duplex.test.mjs` from `tab-dictation`. Fake sockets and Web Audio sources exercise consent, framing, playback, interruption, reader resumption, echo gating, cancellation, stale callbacks and failure handling. These tests cannot establish hardware performance, speaker isolation, or gateway privacy.
