# Tab Dictation · 随页听写

Keep one browser tab open for the microphone. Click into an editor in another tab and speak. When you change tabs or fields, the next audio interval belongs to the newly focused editor. By default, the badge previews speech and a stable sentence goes to the input that was active when you spoke. The adjustable pause threshold starts at 200 ms. Recognition can take longer.

Choose a browser-only session or an independent local service. Both offer a Chinese dashboard and a userscript for ordinary web pages. Neither needs an account or a cloud speech API.

## Microphone controls

You can start the microphone and enroll a speaker without installing a userscript. These sessions keep transcripts in the microphone tab only. Other pages cannot report focus or sensitive fields in this mode. Pause before speaking private information. When an enabled, compatible userscript connects, cross-tab delivery starts with new speech on the existing microphone session. An active owner in another tab takes precedence.

The model panel lists wake routing, required ASR, optional speaker filtering, polish and delivery in order. Wake routing matches finalized text. Select a polish provider and a context scope. Automatic scope shares bounded recent history by origin. Page scope restricts history to the current page and uses extracted terms. It never uploads the full DOM. Sentence scope omits history and hints. Cloud processing requires explicit consent and a configured Worker.

Voice commands take priority, followed by named delivery. Other finalized sentences go to the focused editor when **自动输入** is enabled. Disable all three routes for journal-only transcription. Re-enabling starts a fresh interval. Update the userscript on all destination pages before using this control.

## Optional speaker filtering for shared rooms

Before opening the microphone, check **只写入我的声音（实验）**. Wear your usual headset and speak alone for the first six seconds. Wait for **声纹登记完成**. The second header line shows where CAM++ runs and whether the last segment passed. Close the microphone to discard the reference. Each new microphone session requires a fresh sample.

The [CAM++ Chinese/English model](https://modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced) is about 28 MB. Browser mode downloads a pinned model and runs the speaker worker locally. Private mode sends enrollment and subsequent speech to the same private service as recognition. Model downloads contain no audio. Only model files can be cached.

With filtering on, recognition and verification process the same complete segment in parallel. Text stays out of previews, history, commands, polishing and editors until verified. Timeout, rejection or a missing verifier cannot switch the session to unfiltered dictation. Allow at least a second for a short phrase. Filtering may reject your voice or accept someone else, especially during overlapping speech or playback. It cannot authenticate a person. Try it with auto-send off first.

## Install the microphone page as an app

On HTTPS or loopback, open the microphone page and choose **安装应用**. Use the browser prompt or follow the instructions for your device. Launching the installed app opens that same Dictation path in its own window. Keep it open during dictation. Installation does not grant microphone permission. Cross-tab input requires the matching userscript in the same browser profile.

On the public homepage, /dictation/ and the private Rust /otoji/ page, **可离线** means the dashboard and browser runtime have been cached. For offline speech recognition, first use **语音识别 → 配置 → 下载离线模型** while online, or use an already downloaded browser model. Each origin and browser profile needs its own copy. The private offline fallback records transcripts only in the microphone tab. Server recognition and API features require connectivity.

Navigation prefers the network. An outage or 5xx can fall back to the last complete snapshot. Updating does not refresh an open microphone tab. The service worker only stores fixed frontend assets. Model weights have a separate cache. The offline cache excludes sessions, audio, user vocabulary and userscripts. Clearing site data or browser storage eviction removes offline access.

## Terminal input

Update the userscript to 1.11.0 or use the development loader. Focus the visible WTX or xterm.js pane. Dictation waits for a finalized sentence and uses the terminal's paste handler once. Click **粘贴到终端** to accept the displayed preview early. Early insertion cannot be revised in place. The terminal receives only new suffixes and no Enter, escape or other control characters. Review the line before pressing Enter yourself.

The client skips terminal vocabulary extraction and chat auto-send. Shell programs can interpret plain characters as actions, and the page cannot reliably identify a password prompt inside a terminal. Pause dictation before using a sensitive prompt or a full-screen interactive program.

## Use the browser edition

Open [Otoji Dictation](https://otoji.org/dictation/) with a userscript manager enabled. Install the script, open the microphone page and click **开启麦克风**. The first start prefers Qwen3-ASR 0.6B on WebGPU with shader-f16 and Float16Array support (about 595 MiB of model files plus runtime). The **识别模型** menu lets you choose Auto, Qwen3-ASR or SenseVoice Small (about 228 MiB). Only Auto falls back to SenseVoice if Qwen initialization fails. An explicit choice runs only that model. The dashboard remembers this preference when browser storage is available. A change during recording takes effect on the next microphone start. A failed download may therefore consume bandwidth for both. The browser caches model data where available. The microphone prompt follows model initialization.

Both models run in a browser worker. See the [model selection and local measurements](ASR.md). It uses vocabulary to restore spelling, word breaks and letter case. The dashboard retains audio in memory, and the manager exchanges encrypted focus messages and one-use replies. This requires Web Crypto. Use HTTPS or loopback tabs. Both editions may stay enabled. A working Dev client takes over on each page where it loads.

The independent service below adds Silero voice detection and Qwen3 ASR with per-utterance vocabulary hints. It also works with a private HTTPS host and includes an optional development loader.

## Start locally

Install [uv](https://docs.astral.sh/uv/) and a userscript manager. Chromium with Violentmonkey is the tested combination. Some browsers require enabling “Allow User Scripts” in extension settings.

Run these commands from `tab-dictation/`. The service prepares the installer with its bundled common-word filter. Starting the microphone automatically downloads missing files on the service host. SenseVoice requires about 228 MiB. Native Qwen3-ASR uses SenseVoice for drafts and Qwen for final corrections (about 1.15 GiB together). Choose **识别模型** before starting the microphone. Only Auto falls back to SenseVoice when Qwen fails.

On Windows, use PowerShell.

```powershell
.\start.ps1
```

On macOS or Linux, use a Python 3.13 environment with compatible wheels.

```sh
uv venv --python 3.13 .venv
uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python server.py
```

1. Open [the microphone page](http://127.0.0.1:17860/) and choose **安装用户脚本**. Confirm installation in the manager, then open the microphone page.
2. Choose **开启麦克风** and allow microphone access on this page. Try the test box, then click into a text field on another site. Keep the microphone page open.
3. Click **听写中** in the lower-right corner to inspect the connection, echo cancellation setting, revision count and active vocabulary. Opening the panel preserves the editor focus.
4. End the session with **关闭麦克风**, close the microphone page, or choose the stop command in the userscript menu. The menu can also pause the current page.

To release idle model memory, run with `--lazy` or `-Lazy` on Windows. The service loads the recognizers on the first microphone connection. After 30 seconds with no microphone connection, it drops the models and closes their inference pools. A short reconnect or live update reuses the warm models. The next session after eviction waits for a fresh load. Audio and session data are cleared at disconnect, independently of the model retention window.

For less memory use, run `.\start.ps1 -FastOnly` or pass `--fast-only` to `server.py` to lock the service to SenseVoice. For offline use, prefetch with `python setup_models.py` or `python setup_models.py --fast-only`. This uses SenseVoice alone and omits Qwen3 corrections and vocabulary hints. The installer verifies file sizes and SHA-256 hashes as it downloads. Use `python setup_models.py --verify` with the environment active to recheck installed files.

## Context and routing

- A single microphone tab captures 16 kHz mono PCM in 20 ms frames. It requests echo cancellation and displays the mode reported by the browser. Hardware and browser support vary. A headset can help if playback still reaches the microphone.
- Each focus interval gets a random target ID, a start time and repeated confirmations. The server splits frames at sample offsets. Unassigned speech goes only to the in-memory microphone journal. The service rejects expired targets and stops extending a slice when confirmations stall. On a very slow device the result can have gaps.
- Each interval has its own voice detector and revision history. A late result for an inactive field waits in that tab. It can be applied only if the same element becomes active with unchanged content. Typing or moving the caret discards pending edits. Manual input gives the field a short break before dictation resumes.
- Auto vocabulary is **on by default** after microphone activation. Clear the checkbox before starting to disable it. Add names manually or let the script extract unusual words and accessible names from the active editor's page. The script observes DOM text, ARIA labels and descriptions, referenced names and scrolling. It skips input values. A translucent, click-through toast reports additions and removals beside the badge.
- Choose **可见区域** for the visible viewport, **整个页面** for rendered page text including offscreen text, or **同源网站** for same-origin sharing (the default). It collects from pages you use during dictation, without crawling links. The scheme, host and port must all match. A local Bloom filter screens common English, Chinese and Japanese terms. Select the top 1–128 candidates by observed frequency. The default is 128. A repeated scan replaces that page’s counts.
- The same-origin cache holds encrypted snapshots of up to 12 recent pages per origin and 12 origins per session. Large documents are sampled with bounded scans. Changing away from same-origin mode, disabling extraction or stopping normally clears the cache.
- The badge lists the terms accepted for the current target, with different colors for custom and page-derived terms. Custom terms have priority. The combined list is capped at 128 terms and 1024 characters. A page update fits up to 1700 UTF-8 bytes of JSON. Long labels can reduce the effective count. Candidates can be missed or misclassified. The final recognizer can ignore a hint.
- The standalone Qwen3 decoder shares [one context between its prompt and audio](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/sherpa-onnx/csrc/offline-recognizer-qwen3-asr-impl.cc#L799-L866). Of 1024 positions, this service reserves 224 for audio, 192 for generated text and 64 for the template. It fits whole words into the remaining 544 using the installed [byte-pair merges](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/sherpa-onnx/csrc/qwen-asr-tokenizer.cc). Mixed punctuation and other unsupported runs use a conservative byte count. The badge shows the estimate. The browser edition uses its list for spelling cleanup. The optional cloud editor still gets at most 16 eligible words from the visible page.

## Delivery journal

The notebook automatically omits dense loops of short speech fragments. **2c 短句过滤** restores the raw view when disabled and offers a separate, undoable cleanup of unchanged notes saved before this session. Original session details, speech routing and delivery are independent of this display filter. Only the visible notebook text persists after reload.

After confirmed insertion, the client checks the last 512 characters for Mandarin homophones of observed 2–8 character words. The offline dictionary uses the primary reading without tones, so alternate readings can be missed. Matches get priority in the next vocabulary update. Only eligible visible matches can enter the cloud context. The generated syllable groups include the MIT notice from pinyin-pro. To regenerate, install pinyin-pro@3.29.5 in .run/bench and run node scripts/pinyin.cjs.

Optional rewrite only replaces a unique recognized span in the original focused plain input when its draft and selection are unchanged. It never clicks send. Unsupported editors retain the suggestion in the journal.

The microphone page shows the recognized sentences, time, destination hostname, a short tab ID and the kind of editor. Select **复制** beside any sentence. A correction updates its existing row. If the field accepted a shorter prefix, the journal also shows the text actually written. A late correction waits for its original field. A receipt reports the version and accepted length in UTF-16 code units, never the pre-existing contents of the editor.

While the microphone is active, otherwise unassigned audio is recognized after a short buffer and marked **未投递**. These intervals never enter a tab's response queue. Paused pages and detectable sensitive fields send a time mask without text. A site that cannot run the script cannot mark sensitive fields. Stop the microphone when speaking privately. Closing a session immediately stops recording and discards pending audio, including any unprocessed tail. The delivery details stay in page memory until cleared or closed. Notebook text persists in this browser's localStorage, shared by pages on this origin. Clear the notebook to remove its saved copy.

## Optional DeepSeek suggestions

Recognition, delivery and the journal run without a cloud account. To add suggestions, configure the [private Workers AI endpoint](worker/README.md), then expand **DeepSeek 润稿** on the microphone page. Supply its HTTPS `<worker>.<account>.workers.dev` address and a dedicated Worker service token. A Cloudflare account credential never belongs in this form. This feature is off until you choose **开启润稿**. Keep the Worker disabled for confidential speech.

The dashboard sends only new, finalized sentences whose exact delivery the target confirmed. The optional request contains one sentence, up to 16 uncommon words from the current viewport and up to six earlier transcript/edit pairs from that same origin. Disable automatic vocabulary to omit page words. The page context excludes the manual dictionary, the shared site cache, input values and URL paths. A visible word or the transcript itself may still be private. The dashboard skips recognizable tokens, email addresses, links, long numbers and credential phrases. Filtering is heuristic.

Tabs and routes with the same protocol, hostname and port share one in-memory conversation. Each of up to 32 origins has a sequential queue of up to eight pending sentences. Legacy clients without an origin use separate document queues. Expand **润稿轨迹** beside any sentence for that conversation's requests, visible hints, prior turns, results and delivery receipts. Clearing the journal also cancels pending edits and clears conversations. Stopping, losing permission or replacing code drops the token. A request already delivered to the Worker cannot be retracted.

Use **复制润稿** beside an edited sentence to copy it. By default suggestions appear beside the original and require manual review. Automatic sending requires a separate keyboard action in a supported empty chat editor. The original remains available on timeouts, rejected requests and rate limits. The [model requires paid access](https://developers.cloudflare.com/workers-ai/models/deepseek-v4.1-flash-1017/). The static website deployment does not create a Worker or grant it access to a Cloudflare account.

### Context between consecutive sentences

The private Worker uses [Workers AI prefix caching](https://developers.cloudflare.com/workers-ai/features/prompt-caching/). It puts the stable instructions and history first and sends a random 128-bit session affinity value for each origin conversation. This value contains no URL, target ID or field content. The current sentence and viewport hints go last. This interface cannot require a cache hit before generation.

The dashboard estimates the probability that a request will reuse at least one token. A hit may cover just the system instructions. The actual cached and total prompt tokens appear next to each suggestion when the service reports them. A missing measurement is shown as unavailable.

- Keep the most recent 12 valid per-origin observations. Group them by the time between a completion and the next submission, using gaps up to 10 seconds, over 10 through 60 seconds, and over 60 seconds. These are local heuristics.
- With at least three samples in the current group, a measured preceding response, a gap no longer than 60 seconds and at least 80% hits, allow up to six turns. Otherwise trim to the last two turns before sending. An older turn that was dropped stays dropped. A missing measurement, a failed request or a cold start calls for the shorter history.
- No probe requests are made. Brief conversations can stay short when the provider reports no cached tokens. Clear the journal or stop to reset the history, observations and affinity values.

## Delivery and speech controls

Use the microphone page to choose the scope before double-clicking an empty input. Interim recognition appears only in the badge and journal. The editor receives completed sentences. A newly focused target never receives an older target's pending speech.

| Level | Routing |
| --- | --- |
| 0 | Follow focus without a lock. |
| 1 | Pinned draft while the target page has focus. |
| 2 | Same page, with automatic sending enabled. |
| 3 | Accept speech while a tab using this userscript profile reports focus. |
| 4 | Accept speech even when the browser is in the background. |

Levels 3 and 4 use the **延时发送** checkbox. Background throttling or a suspended tab can interrupt capture. Changing scope starts a new interval. Existing drafts require manual review.

**网页朗读** queues updates on the microphone page using installed local voices. In **自动发现**, send two different messages into the same conversation within five minutes. Only confirmed sends that match new message bubbles count. The script expands from the two bubbles to their nearest common message list, then reads new replies. When it can generate a unique structural CSS selector, it saves an encrypted rule for that exact URL. On a subsequent visit, one new confirmed send must still match the list before playback starts. A missing or ambiguous match restarts discovery instead of expanding to the page. Manual region selection and explicit site rules take priority; only explicit saved rules can opt in to reading existing text.

While the local voice plays, a stronger nearby voice can pause it. Recognition receives silence during playback and for 200 ms after output stops; the microphone clock and any enabled local recording continue. Give a full command once playback has paused. This heuristic is not acoustic echo cancellation: use headphones when soft speech or loud speakers make interruptions unreliable. Stopping the microphone clears playback.

Automatic input names use three unrelated components (4,096 combinations per language). The microphone page filters candidates against the offline common-word list, current hotwords and the last 16,384 UTF-16 units of notebook text. The check runs locally when a new name is assigned. Existing bindings and user-selected names are unchanged.

**语音指令** takes priority over named delivery and ordinary dictation. Focus an editor and say **小音小音绑定输入框小林立即执行**, then speak **小林，明天见，完毕完毕** from another page. Say **小音小音解绑小林立即执行** to remove the binding. Listen for the name cue, dictate across sentences, then finish with 立即发送, 完毕完毕 or “over over”. With 4b2 off this only writes a draft. With 4b2 on, “tata hello over over” requests delivery to an empty bound chat field. It requires one identifiable Send button and an unchanged chat. A click without a confirmed clear is never retried. Closing the mode clears the bindings.

If recognition transcribes a Han input name with a homophone, pause after saying the full name. A unique four-or-more-character match before punctuation (or the end of a segment) can write a draft after the closing phrase. It never auto-sends on a homophone match; review and send the draft yourself.

Select ordinary page text and hover over the Otoji pill to choose **绑定选区朗读**, or enable voice routing and say “Otoji Otoji 绑定选区朗读 over” or “小音小音绑定选区朗读立即执行”. Enable webpage reading first.

### Memory and recognition

Auto checks headroom before loading ASR. Native Windows uses available RAM and commit. Browsers can only estimate pressure from available browser signals. A busy CPU warns without forcing a model change. A running utterance keeps its model. Interim previews decode up to four seconds at a time and reconcile overlaps. The final pass still receives the complete audio for each segment.

The private service offers opt-in local Qwen proofreading through Ollama on the recognition host. It checks installed local weights and memory before each suggestion. It never downloads a language model or sends a failed request to a cloud provider. No model fitting the current budget means the transcript stays unchanged. Suggestions are copy-only. Website titles in the journal travel through encrypted userscript storage and are excluded from proofreading requests.

### Voice console

Enable **语音指令** on the microphone page. Set a prefix and execution phrase of at least four letters or digits each. For example, “小音小音发送草稿立即执行” sends an unchanged OTOJI draft and “小音小音清除草稿立即执行” clears it. Optionally say the active tab title or a bound input name before the command. Focus a text field and say “小音小音，绑定输入框 tata，立即执行” or “Otoji Otoji, bind input box tata, over”. With 4b2 off, say “tata，明天见，完毕完毕” to append a draft from another page. The English call name is editable. Other commands include list, unbind, cancel, help and read selection. For selection reading, enable **朗读** first, then select a short passage in a regular page element. The console displays the most recent 12 commands and replies. A double tone signals command activation. Toggle sounds under **模型**.

Under **适配**, register a phrase for an exact origin, including any non-default port. Map it to a built-in action or explicitly enable a reviewed JavaScript function body. The phrase follows the repeated call name. A script receives the remaining spoken words as `args`, the focused editor as `input` when available, and the page's own DOM. For example, register “uppercase” and say “Otoji Otoji uppercase over” to run this script.

```js
otoji.input.transform(text => text.toUpperCase())
```

The transform receives the cumulative draft for that page during this session. Terminals and automatic sending bypass it. Use `otoji.mic.off()` or `otoji.sleep()` to stop recording until a manual restart. Use `await otoji.sleep(300)` for a short delay. Commands time out after four seconds and are never retried. A timeout cannot undo page effects or cancel JavaScript already running.

Only enable code you trust. The script can access page data and act as you on that site. Site content policies may block it. Do not put credentials in scripts. Rules and source are stored locally on the microphone origin. The command parser requires no language model.

Update both the production script and the Dev loader to enable automatic handoff. A successfully mounted Dev client suspends the production client on that document. Failed Dev loads leave production available.

## Lock a chat editor for automatic sending

Focused input and phrase sending start enabled. Say 立即发送 at the end of a draft to send it. Timed sending requires a separate opt-in. A dashboard by itself cannot arm a target. Install client 1.19.22 or newer and turn on the microphone. Manage **延时发送** on the microphone page. DeepSeek is optional. Cloud suggestions take priority. A cloud failure never switches to a local or raw alternative.

1. Double-click an empty input to pin the destination. Double-clicking text still selects words. Without a provider the pin only writes drafts. For the keyboard shortcut, focus one empty chat editor in a top-level page. Check the conversation and recipient. Use **⌘ Shift Enter** on macOS or **Ctrl Shift Enter** on Windows and Linux. The badge confirms the lock and names the active mode.
2. Speak a sentence. The script requires a final transcript, a receipt for its full text, a matching suggestion and exactly one clear send action. It waits for 1.5 seconds of inactivity by default, adjustable from 0.5 to 5 seconds. New speech, edits or a pending revision interrupt the countdown. The script keeps the sentences in order.
3. Press **Esc** or repeat the shortcut to cancel. Changing focus or switching tabs keeps the destination pinned. Other tabs display the destination title via an encrypted userscript message. Manual changes to the target, navigation, microphone stop, a changed provider or an ambiguous button also end the lock. A click cannot be recalled. Inspect the chat if delivery is uncertain. The journal reports the click and makes no claim that the recipient received it.

Before each click the microphone page must confirm this same pinned interval again during the preview. If confirmation is lost or is 1.2 seconds old, the script cancels automatic sending and leaves the draft in place. Inspect the draft and lock an empty editor again when ready. Ordinary dictation can reconnect without restoring automatic sending.

The client uses a short-lived lock with a fresh random ID. A suggestion for that lock and sentence is encrypted before it enters manager storage. Replayed suggestions cannot send again. The script never retries a click. If the editor is still populated after the click it pauses. Only a clear, visible Send button is supported. There is no fallback to synthetic Enter or a generic form submit. Extra controls, hidden fields, attachments or custom editors may require manual sending.

Speech and model errors can change the meaning or include background voices. Filtering is heuristic. Keep automatic sending off for private, sensitive or consequential conversations. A malicious page controls what its button does. Enable the lock only on trusted sites and check who will receive the message. A blank dashboard test field never sends.

## Review hotwords

Userscript 1.12.0 adds **全部热词** to the microphone dashboard. Search by word or filter by origin. Each site entry includes scheme, host and port. The table shows candidates seen during this session, including words outside the recognizer's current budget. Each frequency is the most recently observed count for that word in its extraction scope.

Delete an individual row or select matching rows for bulk removal. The header checkbox selects every filtered row, including those beyond the first 200. Deleting a manual entry edits the text box. Deleting an automatic entry excludes it from subsequent scans for that origin until recording stops. The table never fetches other pages. Session reports and exclusions use encrypted userscript messages. Stop recording to clear the automatic catalog. Existing text in the manual field stays until you edit it or close the page.

## Permissions and privacy

The microphone is requested only after a click on the dashboard. While enabled, audio streams to the selected recognition service even when there is no editor. A short in-memory buffer accommodates timing differences. The service does not save audio or transcripts to files. Closing the recording session clears the server's targets. Submitted words, partial results and edits can be read by the website receiving them. Review text before sending it. Websites can autosave or react to input events.

The userscript needs access to HTTP and HTTPS pages. It checks the active tab, selection, field type, visibility and common signs of sensitive fields. It skips passwords, one-time codes, recognizable payment fields, read-only inputs and inaccessible cross-origin frames. These checks are heuristic. Pause dictation before entering sensitive information. Browser-internal pages, closed shadow roots and editors that reject normal input events can be unsupported. A site can mark a subtree with `data-no-dictation` or `data-private`. Both markers exclude its editors and vocabulary. The script checks accessible field descriptions, associated forms, open shadow hosts and slots. A protected editor reports only a time mask with an opaque ID so its speech stays out of the journal and proofreading requests.

The script manager shares a short-lived session capability and status between tabs. Each target retrieves its own revisions using privileged, cookie-free requests. No plaintext transcripts or page vocabulary are broadcast through manager storage. The native edition sends a bounded list of candidates to the selected speech service when page vocabulary is enabled. A page may contain private names. Turn the option off before using sensitive sites.

## Private HTTPS host

The HTTP listener binds to `127.0.0.1`. To reach it from another device, use a trusted private HTTPS reverse proxy supporting WebSockets. Preserve the host and path prefix. Keep the dashboard and target sites in the same browser profile on the client device.

```sh
python server.py --public-url https://voice.example.test/dictation
```

Use the corresponding `-PublicUrl` option on Windows. Forward `/dictation` to `http://127.0.0.1:17860/dictation` and open `https://voice.example.test/dictation/`. Install the script from that address so its destination and manager permissions match. Audio and enabled vocabulary now travel to that host. Use a dedicated trusted origin with access controls. Each browser profile or device can open its own microphone at the same time. Choosing **开启麦克风** in a second tab requests a handoff through the same userscript storage. Only the previous owner releases its stream and socket. Once the new capture starts, the old tab attempts to close, discarding its in-memory journal. If the browser blocks closing, the tab stays open with its microphone off. Update the userscript for the window.close grant. Web Locks guard against simultaneous starts on the same origin. Keep one userscript edition enabled per profile. Each recording has a separate random capability, timeline, clock, vocabulary, and journal. Sessions share the local model weights and serialized decoding queues, so concurrent speech may increase latency. The service checks the host and WebSocket origin but provides no user accounts. Restrict access to trusted users.

## Development loader

Install [Bun](https://bun.sh/) and run the following in this directory, or use `.\start.ps1 -Dev`.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
```

The microphone page never refreshes itself. During recording it applies styles in place and queues supported dashboard or engine changes until recording stops. After stop, queued changes apply without navigating or reopening the microphone. Click **停麦后更新** or **立即更新** during recording to request an immediate reload and resume. The service worker holds pending audio in memory for up to 30 seconds for one reload. Replay is journal-only. The recording gap during navigation cannot be recovered. Speaker enrollment and external API consent must be renewed. The notebook saves visible text to localStorage until cleared.

Run the service with `--dev` and keep `bun run dev` running for Vite updates. Open the microphone page and choose **开发版加载器**. After a successful load the Dev edition takes precedence. Vite and [vite-plugin-monkey](https://vite-plugin-monkey.pages.dev/) build a small installer. The development loader requests the latest client from the configured service when the page is active, including when the microphone is off. It also runs on the microphone page for setup. Vite sends a revision when a source file changes. The manager compiles the replacement before disposing the previous client, listeners and UI. During capture it waits for at least two seconds of quiet, completed recognition and finished deliveries, then updates active targets in place, retaining bindings and duplicate-detection cursors for the same live session. Background tabs keep their running client and apply the pending update when focused. Focus locks and an open typed-only session defer the swap. No target page reload is needed. Upgrade the small loader to 1.4.4 while not recording to enable this behavior. Reinstall it for future changes to its own bootstrap or manager permissions.

The dashboard never loads a personal dictionary from the server. The native recognizer receives the selected hints for recognition. Only counts and token usage return to the destination. Keep the Vite server on loopback.

The loader executes downloaded JavaScript with userscript privileges. Use it only with a service you control. The regular userscript runs the installed client without that extra code fetch. Both editions request an isolated manager environment. Browser or manager restrictions may block the development loader.

## Tests

With the Python environment active, build the word filter and run the unit tests. These need no audio hardware or downloaded ASR models.

```sh
python prepare_words.py
python -m unittest discover -s tests
bun run test
```

For a browser test, build the development loader, unpack [Violentmonkey MV3 2.50.0](https://github.com/violentmonkey/violentmonkey/releases/tag/v2.50.0) into `.run/vm/` or set `VM_DIR`, and set `CHROME_PATH` to a Chromium executable that supports loading unpacked extensions. Start `python tests/fixture_server.py` in one terminal. Run the following in a second terminal.

```sh
bun run test:browser
bun run test:browser --stable
```

The fixture uses loopback port 17862, a disposable profile, two synthetic sites, synthetic waveforms and deterministic decoding. It tests routing, input protection, live vocabulary, click-through notifications, device loss and permission revocation. The browser test never uses an existing profile. In development mode it also sends a client revision through the loader and checks that the badge is replaced without reloading the document, changing its draft or opening a second microphone.

To test the public site, build the Otoji web app in the sibling `web/` directory. Its Vite plugin emits eight files under `dist/dictation/` and excludes that path from the main service worker's navigation fallback. Run `bun run test:site` here. This serves the built files temporarily on loopback, adjusts the installer origin and replaces only model inference with a synthetic worker. The site test checks that the dashboard opens no WebSocket.

For a lightweight interface test, run `bun run test:dashboard` after building the site, with `CHROME_PATH` set. It uses an isolated Chromium page, a synthetic input device and scripted delivery events. `bun run test:site --polish` also tests the userscript and the complete focus flow. Both tests intercept Worker requests locally, use a disposable token and leave the system clipboard untouched.

For a focused chat regression, run `bun run test:chat` after `python prepare_words.py`. This requires Chromium and does not need an extension or a live server. It uses a disposable profile and a synthetic chat with deterministic replies, tests both shortcuts and cancellation, and checks that the simulated manager receives no plaintext messages. Use `bun run test:chat --site` to exercise the built public installer and its encrypted reply channel. With a real extension installed in the disposable profile, `bun run test:site --polish` also verifies a complete spoken sentence, a simulated Worker suggestion and exactly one click in the test chat.

For an optional offline model check, provide two distinct short 16 kHz mono PCM16 WAV clips to `python tests/asr_smoke.py first.wav second.wav`. It prints both transcripts to your terminal.

## Data and models

The model installer downloads pinned [SenseVoice](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html), [Qwen3 ASR](https://k2-fsa.github.io/sherpa/onnx/qwen3-asr/pretrained.html) and Silero VAD artifacts from [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models). Model files remain local and subject to their respective terms.

To regenerate the bundled `common-words.bloom` file, install `requirements-words.txt` and run `python prepare_words.py --rebuild` in the virtual environment. The web build reads that 256 KiB file directly and needs no Python packages.

The generated Bloom filter adapts [wordfreq 3.1.1 by Robyn Speer and contributors](https://github.com/rspeer/wordfreq#license). It adds traditional Chinese variants via OpenCC and a small list of interface terms. The derived membership data is distributed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The sources described in the upstream attribution include [OpenSubtitles](https://www.opensubtitles.org/), [Google Books Ngram Viewer](https://books.google.com/ngrams), [Leeds Internet Corpus](http://corpus.leeds.ac.uk/list.html), [Wikipedia](https://www.wikipedia.org/), [ParaCrawl](https://paracrawl.eu/) and SUBTLEX by Marc Brysbaert and colleagues.

## Optional self-hosted access control

Use a dedicated origin. Set both OTOJI_ADMIN_USERNAME and OTOJI_ADMIN_PASSWORD
in the server environment before starting server.py. Choose a strong unique
password. Never put either value in the web build. Persist .run/access.sqlite3
in containers. Existing databases require the administrator environment on
subsequent starts. With no database and neither variable, the existing server
remains unmanaged. Static files alone cannot enforce authentication.

Open 自部署 in the footer. Managed mode initially permits page access and
limits compute and downloads to the administrator. Set each to administrator,
LAN, selected users, or everyone who can reach this deployment. Restricting
the page also restricts the other resources. Use HTTPS beyond loopback and
forward WebSocket upgrades and cookies. Keep one server process per database.
Sessions expire after eight hours or a restart. Previously downloaded copies
and already rendered HTML cannot be recalled. Managed deployments skip PWA
registration. Remove any older offline service worker and avoid caching
or serving the same files from an unprotected reverse proxy.

By default a reverse proxy's loopback connection is excluded from LAN.
For an exclusively private ingress such as Tailscale Serve, --private-proxy
together with --public-url explicitly treats all loopback proxy traffic as LAN.
Never enable this for public ingress, including Funnel. Prefer the user list
when in doubt. Forwarded IP headers are ignored.

To share browser SenseVoice, place only the two matching files tokens.txt and
model.int8.onnx in models/share/ (see public/offline-model.js for source,
length and SHA-256). Authorized users can cache them from the access dialog.
Downloads use 1 MiB chunks. The browser checks both hashes before using the
files. The native server's other checkpoints and dictionaries are not served.
Browser inference also needs the browser runtime assets. The compute grant
covers the native /live session, including recognition and local polishing.

For browser Qwen3-ASR 0.6B, use the eight pinned files listed in
public/offline-model.js under models/share/. Build the browser runtime
with buildPrivateOffline from web/dictation.build.ts into .run/offline.
Browser Qwen needs compatible WebGPU hardware. Check the ASR matrix
for available paths. A benchmark records one reference sample separately,
then tests enabled paths sequentially. Remote testing requires consent.
Results expire after one hour or a change of device or environment.
Page heap and process RSS are different metrics and exclude some GPU costs.

### Local microphone history

Local recording starts with the microphone by default. Disable 本地录音
to stop saving. Replay history stays in this browser profile and origin
unless you export it or grant folder access. Selecting a remote ASR
provider still sends recognition audio to that provider. Active audio
uses about 29 MB per hour (16 kHz mono IMA ADPCM). Mic-off gaps take
no audio space. Abrupt exits can lose the last partial segment (up to
30 seconds). Browser storage is limited and can be evicted.

回放 lets you seek, export or delete by day or hour. Offload verifies
each file before removing its IndexedDB audio. Keep site data for the
index. Deletion can also delete the linked files. Choose a private
folder outside cloud sync for local-only storage.

Unprocessed recognition frames use a separate encrypted temporary
IndexedDB queue with a session-only key. If storage fails, memory
fallback holds at most five minutes. Wait for a backlog longer than
five minutes to drain before applying an update.

### Otoji Radio (Network, advanced)

Open 网络, roll a private room code and a spoken peer name, and share
only the room code through a trusted channel. Each participant chooses
a distinct prefix. Click 加入电波 on each device. Select an online peer
to send text, or speak its name at the start of a sentence. A finalized
radio message goes to that peer's in-page inbox. Incoming text never
executes commands or writes to another application. Keep the panel
closed to stay connected. Exit to clear the in-memory messages.

Room codes use 32 random symbols from a 64-character alphabet by default.
Complexity checks on custom codes cannot establish actual entropy.
Use generated secrets. The existing Otoji signaling service sees
a derived room identifier, connection metadata and ciphertext. WebRTC
and STUN can disclose network addresses. Names are self-asserted.
Anyone with the secret can join. Use a new code to change membership.
Self-hosters must allow wss://otoji.org/signal/ under connect-src.
No audio track, transcript history, or local hotword list is shared
through the mesh. Separately configured speech recognition providers
still process dictation. The mesh uses direct connections without a
paid TURN fallback. Some network combinations cannot connect.

### Local voice activity detection

Use 休眠规则 → 配置 → 检测模型. Automatic mode runs the pinned
Silero v4 model on the browser CPU and reports fallback to adaptive
volume if the worker fails. Explicit Silero or WebRTC VAD pauses ASR
on detector failure. The two volume options require no model. Always-on
mode and disabled sleep rules bypass this gate. Neural speech detection
does not verify the speaker or filter other people's voices.

The microphone and optional local recording continue during light
sleep. Only detected speech with bounded pre/post-roll and synthetic
silence for end-of-sentence processing reaches the decoder. A sleeping
browser decoder may unload after its deep-sleep timeout. A connected
shared server can keep its weights resident. Use privacy mode or the
automatic microphone-off timer to stop recording while away.

### Voice feedback

With voice commands enabled and the current userscript connected, say
小音小音发送反馈按钮太小立即执行 or Otoji Otoji send feedback Larger buttons please over.
The parser only commits a finalized command. Feedback is an opaque text
argument, never another command. The 12-second command deadline unwinds
the open frame and raises tab-dictation:command-panic to the mic dashboard.

The browser submits only the argument to https://otoji.org/feedback.
The Pages Function expects a production OTOJI_FEEDBACK_WEBHOOK encrypted
secret for a private Slack channel. Never place the URL in a frontend
build, repository or test fixture. No database, read API, automatic
retry or user-controlled destination. The endpoint accepts at most
1000 UTF-16 code units. Delivery timeouts have unknown status.
Verify with node --test feedback.test.mjs from web/ using mocked Slack.
