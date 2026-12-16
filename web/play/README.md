# OTOJI Playground

Open [the playground](https://otoji.org/play/) or choose **接入应用 → 在线运行** on the dashboard. The dashboard passes only the validated, portable settings for dictation and extension examples. JR opens the public playground in a separate tab. Settings stay in the URL fragment. Shared links can reveal those settings.

- [Basic dictation](https://otoji.org/play/?demo=dictation) renders successive transcript revisions.
- [Streaming chat](https://otoji.org/play/?demo=chat) appends finalized text to a local draft. Sending adds a message to this demo only.
- [Voice commands](https://otoji.org/play/?demo=commands) checks a fixed phrase against three actions.
- [Reading](https://otoji.org/play/?demo=reading) can read new sentences using a local Chinese system voice.
- [Meeting notes](https://otoji.org/play/?demo=meeting) tracks partial and final text and starred items.

Use **播放文字** to stream a sample without a microphone. Edit the JavaScript and press **运行**. **独立预览** transfers the current draft to a second window using a short-lived same-origin channel. Reloading resets example code.

The editor uses Sandpack with its remote bundler disabled. Edited code runs in a sandboxed frame. The trusted parent controls microphone access through the browser SDK and passes text updates to the preview. Only run code you trust before turning on the microphone. Model assets may download on first use.

The four external launchers submit the current sample code, simulator, and that example’s portable settings to the chosen service. The launchers exclude captured audio, runtime transcripts and edits made inside the preview. Code typed into the editor is included and may become public. External examples provide simulated input and link back to the original hosted microphone example.

## Test

From the web directory, build with Vite. From tab-dictation run `node tests/playground-browser.mjs` with CHROME_PATH pointing to Chrome. The test intercepts third-party form submissions, uses synthetic capture and replaces the model worker. Run `node tests/playground-examples.mjs` to exercise the five example scripts independently.
