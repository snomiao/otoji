# Optional Qwen live transport

The browser sends selected audio through a local relay to Alibaba Cloud Model Studio. The provider may bill the holder of the key and retain data. The transport sends no audio through otoji.org. Use a temporary, narrowly scoped provider token in a trusted dashboard. A process listening on the relay port can read the token and audio. Never enter credentials on an untrusted page or machine.

## Run the relay

Start the relay on the machine running the browser. From `tab-dictation`, run the following command for the public dashboard.

```sh
cargo run --release --locked --manifest-path connector/Cargo.toml --bin otoji-live-relay -- https://otoji.org
```

For the private dashboard, replace the argument with its exact HTTPS origin, such as `https://jr.onca-tint.ts.net`. For a local dashboard use its exact loopback origin, such as `http://127.0.0.1:17860`. Omit the trailing slash and path. The relay permits one configured origin at a time. A browser may ask for local network access. Stop the relay with Ctrl+C.

The installer includes `otoji-live-relay` when the pinned source release contains it. It never starts the relay automatically. Older releases can still run the existing `otoji-connect` file client. No API keys are accepted in process arguments or endpoint URLs.

## Use the caption panel

1. Start the trusted relay for the dashboard origin. Enable the microphone with browser recognition or a connected local model.
2. Open **实时字幕** in the footer. Select the workspace region and model. For a translation model, choose a target. LiveTranslate 3.5 also allows explicit source selection.
3. Enter your workspace ID and temporary key. Read the cost and privacy notice, check the consent box, then click **开始字幕**. Changing settings requires fresh consent.
4. Speak when the panel indicates it is connected. Original and translated text remain separate from notes, input delivery and voice commands. **复制定稿** copies only confirmed content.
5. **停止并定稿** stops new audio and waits for terminal events. **关闭** cancels immediately and clears both text fields. There is no key or subtitle persistence.

The dashboard forwards eligible 16 kHz Float32 frames after masking sensitive or paused speech. The panel accepts only new samples after the session becomes ready. It trims overlapping samples, rejects old buffered audio and converts to PCM16 before sending. There is no microphone request from the panel itself. A failed external session leaves local recognition available.

## Start one session

Load `browser/qwen-live.js` as a script. Only call `open` in response to explicit consent for this session. Use fresh PCM captured after consent. Feed signed mono 16 kHz PCM16 frames at capture speed and keep local fallback available.

```js
const session = await window.OtojiQwenLive.open({
  model: 'qwen-audio-3.1-asr-flash-streaming',
  region: 'ap-southeast-1',
  workspace: workspaceId,
  token: temporaryToken,
  consent: confirmedForThisSession,
  source: 'auto',
  signal: controller.signal,
  onPartial: text => showDraft(text),
  onFinal: text => showOriginal(text),
  onTranslation: (text, {final}) => showTranslation(text, final),
  onError: error => resumeLocalRecognition(error)
})
// Repeat for each new Int16Array. Stop when push returns false.
session.push(pcmFrame)
const {text, translation} = await session.finish()
```

Each callback gives a cumulative replacement string. Keep translations in a separate display channel and never execute them as commands or use them to overwrite source notes. A translation-only result has an empty `text`. Partial results can change. Only completed items contribute to the final result. `finish()` flushes the last short frame and waits for the provider's terminal event. `session.cancel()` or aborting the signal discards pending results and closes the connection. Cancellation cannot recall already transmitted audio. Handle rejection from both `open` and `finish`. Clear references to the key when the session ends.

| Model ID | Source | Target | Transport |
| --- | --- | --- | --- |
| `qwen-audio-3.1-asr-flash-streaming` | Automatic or language hint | None | Binary PCM |
| `qwen-audio-3.1-asr-flash-message` | Automatic or language hint | None | Binary PCM with intermediate results requested |
| `qwen3.8-livetranslate-flash-realtime` | `auto` | Required | Base64 PCM, text output |
| `qwen3.5-livetranslate-flash-realtime` | `auto` or explicit | Required | Base64 PCM, text output |

The adapter supports `zh`, `en`, `ja`, `ko`, `fr`, `de`, `ru`, `es`, `pt` and `ar`. For translation, provide both `source` and `target`. Message may provide only final results for some languages. Check model availability in the selected workspace and region before enabling.

## Wire format

The relay listens only at `ws://127.0.0.1:17873/stream`. The first frame is a JSON object with exactly five fields, `type` set to `connect`, `model`, `region`, `workspace` and `token`. The relay validates the model, limits the workspace to a single DNS label and accepts only `cn-beijing` and `ap-southeast-1`. It builds the provider host from the workspace and region under `maas.aliyuncs.com`, sends an Authorization bearer header via TLS, and replies with `{"type":"connected"}` once the upstream socket opens. Other endpoints and redirects are unsupported. Browser Origin checks restrict cross-site browser calls. Native programs can set their own Origin header.

* Recognition uses `/api-ws/v1/inference`. The adapter waits for `task-started`, sends binary little-endian PCM frames of up to 100 ms, revises results by sentence ID and waits for `task-finished` after sending `finish-task`.
* LiveTranslate uses `/api-ws/v1/realtime?model=<model>`. After `session.created`, the adapter negotiates text output and waits for `session.updated`. It sends `input_audio_buffer.append` and drains results from `session.finish` through `session.finished`. Version 3.8 appends deltas. Version 3.5 replaces text and pending previews.

The browser allows 15 seconds to open, 30 seconds of input inactivity, 30 seconds to finish and 10 minutes of audio per session. The relay caps sessions at 11 minutes, eight simultaneous connections and 256 KiB per WebSocket message. It does not log the connection payload or retry requests.

## Verification

```sh
node --test tests/qwen-live.test.mjs tests/live-panel.test.mjs
cargo test --locked --offline --manifest-path connector/Cargo.toml
```

The tests use fabricated events and loopback WebSockets only. They do not test provider availability, billing or an actual account.

## Provider references

* [Streaming WebSocket guide](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api), [client events](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-client-events) and [server events](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-server-events)
* [Message WebSocket guide](https://help.aliyun.com/en/model-studio/qwen-asr-message-websocket-api), [client events](https://help.aliyun.com/en/model-studio/qwen-asr-message-client-events) and [server events](https://help.aliyun.com/en/model-studio/qwen-asr-message-server-events)
* [LiveTranslate WebSocket guide](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/livetranslate-realtime-websocket-access), [client events](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/live-translator-client-events) and [server events](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/live-translator-server-events)
