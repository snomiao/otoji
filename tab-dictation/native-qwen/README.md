# Qwen3-ASR on Apple Silicon

From this directory, with Rust and the Xcode command line tools available, run
`sh install-macos.sh https://dashboard.example` using the exact HTTPS origin
of the trusted Otoji dashboard. Include any nonstandard port. Omit the path.

The installer builds the locked Rust dependencies and checks SHA-256 hashes for
the [Qwen3-ASR 0.6B weights and tokenizer](https://huggingface.co/Qwen/Qwen3-ASR-0.6B/tree/5eb144179a02acc5e5ba31e748d22b0cf3e303b0).
The installer accepts an optional second argument for each independent login agent.

| Argument | Port | Login agent suffix | Official download |
| --- | --- | --- | --- |
| `bf16` (default) | 17869 | none | 0.6B, about 1.9 GB |
| `q4` | 17870 | `-q4` | Reuses the same 0.6B files |
| `1.7b-q4` | 17871 | `-17-q4` | 1.7B, about 4.7 GB |

For example, `sh install-macos.sh https://dashboard.example q4` adds the smaller
quantized decoder alongside BF16. Each port accepts one configured origin.
Health checks for Q4 verify connectivity and report `loaded` separately.
The first prepare or decode maps the verified source weights read-only and packs
decoder attention and feed-forward projections into GGML Q4_0 on the CPU, one
matrix at a time. Metal performs inference. The encoder, token embedding and
tied output projection retain their original precision. This differs from the
browser ONNX export. Keep model files immutable while the service is running.
The Q4 process drops its model after roughly two minutes without inference.
A subsequent request includes conversion and warmup costs. Speed and character
accuracy depend on the device, memory pressure and material. In a Mandarin
sample with an English product name, the 1.7B Q4 path returned an English
translation. Automatic review requires local speed and accuracy measurements
before using that path. Compare several recordings in your own languages.

The default login agent
`org.otoji.native-qwen` loads the model into unified memory at login. Metal is
required. This service runs independently of the Whisper agent.

- `GET http://127.0.0.1:17869/health` reports the model after loading.
- If health advertises `prepare: true`, the dashboard posts an empty
  `application/octet-stream` body to `/prepare` before recognition. The service
  runs one second of generated silence through Metal with a three-token cap.
  A successful prepare or decode suppresses warmup for 30 seconds. There is no
  periodic keepalive. Benchmark totals include preparation time.
- `POST /decode` accepts at most 16 seconds of 16 kHz mono signed little-endian
  PCM16, with `Content-Type: application/octet-stream`. Languages are detected
  automatically. Each request is independent. No hotword prompt is supported.
- All calls require the configured Origin. This limits access from other web
  pages. Local programs can supply their own Origin header.

For a temporary foreground run after building, use
`target/release/otoji-native-qwen "$HOME/.local/share/otoji/models/qwen3-asr-0.6b" https://dashboard.example`
with the agent stopped. To unload the login agent for the current login, use
`launchctl bootout "gui/$(id -u)/org.otoji.native-qwen"`. To prevent it starting
on later logins, also move `~/Library/LaunchAgents/org.otoji.native-qwen.plist`
out of LaunchAgents.
