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
macOS and Windows on x64, Linux and macOS on arm64.

`otoji node` and `otoji gdoc` are the package's JavaScript, and so is every
command line the native CLI does not know as its own, such as a bare room
(`otoji my-room`) or no arguments at all: they go to `otoji-node.mjs` as they
are. They need Node 22 or later (or Bun) and nothing else, as before: the
`otoji` command is a small static binary that starts wherever node does,
also on Alpine (musl), Android, an old glibc, a container without ALSA, and
Windows without the Visual C++ Redistributable. On Windows on arm64, which has
no native build, `otoji` is that JavaScript alone.

The native commands run a second binary that the package installs beside it,
`otoji-full`, and that needs more:

- on Linux, glibc 2.34 or later and the C++ library of GCC 12 or later
  (`libstdc++.so.6` with `GLIBCXX_3.4.30`): Ubuntu 22.04, Debian 12, Fedora 36
  and later, but not RHEL 9 and its rebuilds or Amazon Linux 2023, whose
  `libstdc++` is GCC 11's; OpenSSL 3 (`libssl.so.3`) and the ALSA library
  (`libasound.so.2`: the `libasound2` or `alsa-lib` package). It does not run
  on musl (Alpine) or Android;
- on Windows, the Microsoft Visual C++ Redistributable (`VCRUNTIME140.dll`,
  `VCRUNTIME140_1.dll`).

Where one of them is missing, a native command fails: with the system's own
message (`error while loading shared libraries: libasound.so.2`), and on musl
and Windows with a line of `otoji`'s that says what is missing. `otoji node`
and `otoji gdoc` still work.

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
