# otoji

> 音字 — realtime speech ⇄ text, and the CLI bridge for
> **[otoji.org](https://otoji.org)**: wire any terminal's stdio into a voice graph.

```bash
bun i -g otoji     # or: npm i -g otoji, pnpm add -g otoji
otoji --help
```

The `otoji` command is the native otoji CLI (Rust), the same as
`cargo install otoji`: `listen`, `devices`, `mic`, `kws`, `file`, `server`,
`signal`, `transcribe`, `say`, `ls` and `read`, with on-device SenseVoice
speech recognition. The package installs the build for your platform: Linux,
macOS and Windows, on x64 and on arm64.

`otoji node` and `otoji gdoc` are the package's JavaScript, and so is every
command line the native CLI does not know as its own, such as a bare room
(`otoji my-room`) or no arguments at all: they go to `otoji-node.mjs` as they
are. They need Node 22 or later (or Bun) and nothing else, as before: the
`otoji` command is a small static binary that starts wherever node does,
also on Alpine (musl), Android, an old glibc, a container without ALSA, and
Windows without the Visual C++ Redistributable.

The native commands run a second binary that the package installs beside it,
`otoji-full`, and that needs more:

- on Linux, glibc 2.34 or later and the C++ library of GCC 12 or later
  (`libstdc++.so.6` with `GLIBCXX_3.4.30`): Ubuntu 22.04, Debian 12, Fedora 36
  and later, but not RHEL 9 and its rebuilds or Amazon Linux 2023, whose
  `libstdc++` is GCC 11's; OpenSSL 3 (`libssl.so.3`) and the ALSA library
  (`libasound.so.2`: the `libasound2` or `alsa-lib` package). It does not run
  on musl (Alpine) or Android;
- on Windows, the Microsoft Visual C++ Redistributable of its architecture
  (`VCRUNTIME140.dll`, and on x64 also `VCRUNTIME140_1.dll`).

Where one of them is missing, a native command fails: with the system's own
message (`error while loading shared libraries: libasound.so.2`), and on musl
and Windows with a line of `otoji`'s that says what is missing. `otoji node`
and `otoji gdoc` still work.

## Launch a browser dashboard from an exported configuration

Use `otoji/dictation` for speech recognition settings and `otoji/ext` for
voice commands, input routing and reading. Both open the Otoji dashboard
for confirmation. Your page receives no transcript or microphone access.

Download the browser SDK from [the integration dialog](https://otoji.org/#popup=chain-dialog)
and run `npm install ./otoji-browser.tgz` in a web project. The archive only
contains the browser modules and types. Projects that also need the native CLI
can install the full CLI package from this checkout.

For a browser without a bundler, extract the archive and serve the four
`.mjs` files together at your site's root.
Choose a JSON file exported from Otoji, then click the button.

```html
<script type="importmap">
{"imports":{"otoji/dictation":"/dictation.mjs","otoji/ext":"/ext.mjs"}}
</script>
<input id="chain" type="file" accept=".json">
<button id="launch" disabled>Open Otoji</button>
<script type="module">
  import OtojiDictation from 'otoji/dictation'
  import OtojiExtension from 'otoji/ext'

  const picker = document.querySelector('#chain')
  const launch = document.querySelector('#launch')
  picker.onchange = async () => {
    launch.disabled = true
    const file = picker.files[0]
    if (!file) return
    const config = JSON.parse(await file.text())
    launch.onclick = () => {
      if (config.part === 'ext') OtojiExtension(config).open()
      else OtojiDictation(config).open()
    }
    launch.disabled = false
  }
</script>
```

Both launchers expose a `url` string. The default dashboard is
`https://otoji.org/`. Pass a trusted HTTPS or HTTP loopback URL as the
second argument, for example `OtojiDictation(config, {baseURL: 'http://localhost:17860/'})`.
The URL fragment contains the full `otoji.chain.v1` configuration, up to
16 KiB of UTF-8 JSON. Keep secrets and private text out of it because
the dashboard and browser history can read the fragment.

### Embed a browser recognizer

For embedded recognition also host `dictation-runtime.mjs` next to the
launchers. Serve Otoji's browser dashboard assets (engine, worker and
model loaders) on the same origin. The embedded runtime accepts only
`asr-model` and `endpoint-ms`. Other dashboard settings require `.open()`.

```js
import OtojiDictation from 'otoji/dictation'

const session = await OtojiDictation({
  schema: 'otoji.chain.v1', part: 'dictation',
  settings: {'asr-model': 'browser-lite', 'endpoint-ms': 200}
}).create({
  baseURL: new URL('/', location.href),
  onText(text, {target}) {
    // Each revision replaces the prior text for this target.
    document.getElementById(target)?.replaceChildren(text)
  }
})
document.querySelector('#start').onclick = () => session.start()
document.querySelector('#stop').onclick = () => session.stop()
```

### Install the shared extension clients

`attach(host)` loads `ext-runtime.mjs` from beside the launchers. It requires
a trusted dashboard or content-script host with the existing Otoji transport.
The adapter in `web/extension/otoji-ext.mjs` exports the same factory.
Importing it grants no permissions, starts no microphone and sends no messages.

```js
import OtojiExtension from 'otoji/ext'

// Supply the host from your extension, after reviewing the settings.
const installed = await OtojiExtension({
  schema: 'otoji.chain.v1', part: 'ext',
  settings: {'command-input': true, 'named-input': false,
    'named-send': false, 'reply-reading': true, 'reply-mode': 'auto'}
}).attach(host)
// When session ownership changes, call installed.wake?.() and installed.reading?.().
window.addEventListener('pagehide', () => installed.dispose(), {once: true})
```

The full host contract is in `ext.d.mts`. Set `local` only on the trusted
dashboard. Provide synchronous GM storage and removable subscription handles,
session ownership, authenticated encryption callbacks, and an event adapter
that honors the supplied AbortSignal. A page host also needs editor safety,
insertion and send callbacks for wake routing, plus removable menu commands
for reading. Never expose those capabilities to untrusted page scripts.

The synchronous `configure(settings, signal)` callback applies validated
settings to the host's controls and relay policy. Missing switches are off.
The dashboard must mirror `command-input`, `named-input`, `named-send` and
`command-speak` before returning. The wake client installs when either input
switch is enabled. The reading client requires `reply-reading`. The host
still owns live session updates, reading rules and speech output, ordinary
focused input, and any authorization to send. No extension storage bridge,
session keys, or site permissions are provisioned by this module.

Run `npm run build:ext` in `cli` after editing the userscript clients or
portable settings schema. The package also regenerates the module on prepack.

## `otoji node` — bridge a terminal into a graph

The **CLI pipe** node of the graph. Text arriving at a pipe node in the graph
is written to stdout (one line per message); each line you type (or pipe in)
on stdin is sent into the graph's pipe node(s). It connects to the signaling
relay over a plain WebSocket — no WebRTC.

```bash
# Copy the target from the pipe node in the graph (host/room/nodeId):
npx otoji node otoji.org/keen-gibbon-4a0d/pipe-ab12

# Just a room code targets every pipe node in that room:
otoji node keen-gibbon-4a0d            # interactive
otoji node my-room | grep ERROR        # consume transcripts downstream
some-producer | otoji node my-room     # feed text into the graph
otoji node my-room -d                  # -d: log activity to stderr
```

`$OTOJI_ROOM` sets the default target; `$OTOJI_SIGNAL` overrides the signaling
endpoint (defaults to `wss://<host>/signal`). Requires a global `WebSocket`
(Node 22+, Bun, or Deno).

## `otoji gdoc` — realtime Google Docs bridge

Feeds the web app's **Google Doc** node in *live* mode. Runs a headless Chrome
(raw CDP — still zero-dep) that opens the doc and watches its realtime sync
channel; on every remote edit the doc text is re-exported and pushed to the
node over SSE, typically ~1–3 s behind the collaborator's keystrokes.

```bash
otoji gdoc "https://docs.google.com/document/d/<id>/edit"   # pre-open a doc
otoji gdoc --port 8992                                      # docs on demand via /live?doc=<id>
otoji gdoc --headed                                         # sign in once for private docs
```

The Chrome profile persists at `~/.otoji/gdoc-chrome`, so a one-time
`--headed` sign-in unlocks private docs for later headless runs. Public
("anyone with link") docs need no login. Without the bridge, the node's
default *poll* mode reads the Docs API directly from the browser using an
OAuth token — no local process required.

For the on-device speech models (ASR/TTS) as Node/Bun bindings, see
[`@otoji/core`](https://www.npmjs.com/package/@otoji/core). Full project:
<https://github.com/snomiao/otoji>.

## License

MIT
