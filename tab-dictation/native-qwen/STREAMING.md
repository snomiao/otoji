# Incremental native Qwen dictation: trace and wire contract

Enable **唤醒规则 → 配置 → 本机 Qwen · 增量识别** before loading a Metal model. This requires a native build with the new endpoint. Installed older builds keep full-utterance decoding.

Audio encoding is incremental. The decoder regenerates text from audio each second. Conditioning on an earlier text prefix caused duplicated words on a Chinese FLEURS clip when the script changed across drafts. Both 0.6B builds reproduced this. With prefix conditioning disabled the BF16 final matched the whole-clip transcript exactly. On that 3.744 s clip the four sequential requests took 111, 181, 250 and 255 ms excluding capture time. The Q4 fix compiled on Metal but memory pressure prevented a second run.

The dashboard counts all draft and final decode time when estimating throughput. First draft, changed draft cadence and speech-end-to-final are separate wall-clock metrics. Only numeric timing samples stay in memory.

## Trace of the current path (legacy, kept unchanged)

### PCM ownership

1. The microphone page sends 648-byte frames to the engine socket:
   an 8-byte little-endian float64 capture stamp (epoch ms) and 320 PCM16
   samples (20 ms at 16 kHz). `Timeline.frame` drops stale (`> RETAIN`) or
   future frames, trims overlap against `lastFrame`, converts to `Float32` and
   keeps at most 91 frames (about 1.8 s) in `Timeline.frames`.
2. Frames belong to nobody until a focus heartbeat (`/tick`, `/release`)
   assigns an interval `[start, at]` to a `Target`. `Timeline.deliver` copies
   the assigned sub-ranges into `Target.feed`, advancing `target.cursor`, so
   every sample is delivered to at most one target. Masked intervals
   (`sensitive`, `paused`) never reach a decoder. Unassigned speech that
   outlives `RECLAIM` goes to the orphan (`no-target-N`) log target.
3. `Target.feed` keeps up to 0.30 s of pre-roll while not live. After 40 ms of
   voiced energy the utterance becomes live: `results.push('')` opens a new
   utterance index and `chunks` grows until the cut.

### VAD cuts

The upstream page runs Silero / WebRTC VAD and only gates frames. Inside the
engine an utterance is cut by `Target.finish` when trailing silence reaches
`queue.endpointSamples` (default 200 ms, configurable 100 to 1500 ms via the
`endpoint` setting), when it reaches 12 s, when the target is closed (release,
expiry, newer focus), on `finishCapture` (stop) and when `canSleep` reclaims an
idle decoder. A cut pushes one final job with the whole utterance and clears
`chunks`. The next live run on the same target is a new utterance index.

### Jobs, revisions and backlog

- `Queue.push(target, final)` copies PCM out of the target into a fresh
  `Float32Array`. Drafts copy only the last 4 s (`PREVIEW_SAMPLES`, marked
  `rolling`); finals copy the whole utterance. The job keeps the utterance
  index, the frozen speech range and the absolute `start`/`end` sample
  positions (`target.sampleStart`, `target.sampleEnd`). `sampleStart` is
  constant for the live lifetime of an utterance.
- One job is in flight (`queue.busy`). Drafts are only queued when no job is
  in flight or waiting for this target, at most every 0.6 s of audio (4 s for
  Whisper). At most 8 jobs may wait; more fails the session, except while
  finishing.
- The worker receives `{type:'decode', id, samples, final, names?}` with the
  sample buffer transferred (the engine no longer owns it) and must answer
  exactly one `{type:'result', id, text, confidence?}` or an `error` that
  closes the session. `Queue.result` ignores any id other than the current one.
- `Queue.complete` writes the text into `target.results[index]`. Rolling drafts
  are merged into the previous draft by `mergePreview`. Every change
  increments `target.version`, the revision the editor polls with
  `X-TD-Version`. `finalized` marks how many utterances are authoritative.
  Drafts are never finalized, and the editor and auto-send only act on the
  finalized prefix (`finalLength`).

### Cancellation

- `releaseDecoder` (sleep, close, abort, `adopt`) calls `worker.terminate()`.
  The native decoder aborts every fetch with its `AbortController` and then
  never emits.
- A target that is edited, cancelled or discarded keeps its jobs, but the
  result is not written (`target.discarded`) or not delivered (`reason`).
- `finishCapture` (stop) flushes every open target as a final job, so speech in
  progress at stop is still decoded.

### Native Qwen service

`native-qwen` is a loopback-only `tiny_http` server, one process per model and
precision (`17869` BF16 0.6B, `17870` Q4 0.6B, `17871` Q4 1.7B). Every request
must carry exactly one `Host` equal to its pinned address and exactly one
`Origin` equal to the trusted HTTPS origin given on the command line.
`GET /health` reports identity, `POST /prepare` warms Metal with silence and
`POST /decode` transcribes one whole PCM16 body (2 bytes to 16 s), always in
automatic language mode. Nothing is logged or persisted, and buffers are zeroed
after use. The Q4 builds unload after 120 s idle.

## Negotiated incremental contract (new, opt-in)

The legacy contract above stays byte-for-byte. The new path is used only when
both sides opt in:

- The client opts in with `prepare(progress, signal, mode, {incremental:true})`
  or `nativeDecoder(mode, {incremental:true})`. Default is off.
- The server advertises `"stream":1` in `/health`. Without it the client keeps
  using `/decode` only.

### Endpoints

All requests keep the `Host` and `Origin` checks and the CORS reply headers.
Parameters are in the query string so no new request headers (and no change
to the preflight allow list) are needed. They carry no text or audio.

`POST /stream?session=<32 hex>&seq=<n>&offset=<samples>[&final=1]`
with `Content-Type: application/octet-stream` and a PCM16 LE body.

- `session` is a random 128-bit id chosen by the client per utterance. It is
  never reused and is not derived from focus keys.
- `seq` starts at 0 and increases by 1 per request. `offset` is the number of
  samples the client has already sent in this session. A request opens the
  session only when `seq=0` and `offset=0`.
- The body holds only samples that were not sent before. It may be empty only
  on a final request.
- `final=1` feeds the tail, runs `finish_streaming` and closes the session.

Replies:

| Status | Body | Meaning |
|---|---|---|
| 200 | `{"text":s,"stable":s,"revision":n,"final":b}` | `text` is the whole utterance hypothesis, not a tail. `stable` is the prefix unchanged since the previous revision. `revision` increases when `text` changes. |
| 400 | `{}` | Malformed parameters or body. |
| 409 | `{}` | Unknown session, duplicate or out-of-order `seq`, wrong `offset`. The session is dropped. |
| 413 | `{}` | Session over the audio limit. The session is dropped. |
| 429 | `{}` | Too many open sessions. |
| 500 | `{}` | Decoder failure. The session is dropped. |

`POST /stream/cancel?session=<32 hex>` with an empty body drops the session
and answers 204 whether it existed or not.

### Server limits

- At most 4 open sessions per process. One model per process isolates the
  BF16 and Q4 profiles.
- At most 30 s of audio per session (the engine cuts at 12 s).
- A session idle for 30 s is dropped. Sessions are also dropped when the Q4
  engine unloads.
- Language is always automatic. Chunks are 1 s, 32 tokens per interim step,
  192 tokens for the final flush (as `/decode`).
- Accumulated audio is zeroed when the session ends.

### Client behaviour

- Decode packets gain an optional `stream:{key, start, end}` field only for
  workers that set `incremental === true`. `key` identifies the target and
  utterance index; `start` and `end` are absolute sample positions of the
  copied PCM. Other workers receive the exact legacy packet.
- A draft sends only the samples after what this session already sent. If the
  draft window starts after that point (a gap after skipped drafts), the
  session is cancelled and the utterance falls back to legacy rolling drafts.
- Draft results carry `whole:true`. `Queue.complete` then replaces the draft
  instead of merging it as a rolling tail.
- A final sends the remaining samples with `final=1`. If the session is
  unusable or the stream request fails, the same final PCM is decoded once via
  `/decode`. Exactly one `result` is emitted per decode id.
- `terminate()` cancels open sessions (best effort) and aborts fetches.
- At most 8 sessions are tracked client-side. Older ones are cancelled.

## Tests that pin the contract

Existing (must keep passing): `tests/browser-engine.test.mjs` native decoder
cases (`/decode` PCM, identity pinning, Q4 routes, no remote fallback),
draft, rolling merge, finalize, cancellation and finishing tests.

New:

- Rust (`native-qwen/src/sessions.rs`, std only, run with `rustc --test`):
  split delivery, short tail, overlap (wrong offset), duplicate seq, out of
  order, cancellation, session and audio limits, idle expiry, query parsing.
- JS (`tests/browser-engine.test.mjs` with a fake transport): negotiation off
  by default, legacy packet unchanged, only new samples per request, short
  tail, gap fallback, failed stream falls back once without double delivery,
  terminate cancels, repeated long speech never resends a prefix.
