# Testing the local audio graph

Use these checks when changing capture, recognition, playback or the model
runtime. Start with synthetic signals and mocked providers. Save hardware
measurements for a separate run on each supported device.

This plan combines ten Codex research reviews (R01–R10) of
[`8f92fd9`](https://github.com/snomiao/otoji/tree/8f92fd9fe8f470c7e50efec590dfd7bf9d444ffa).
The web sources were unchanged at `7320d70`. The checks below are proposals.
They make no claim about measured performance or support for new models.

## Follow one utterance across the graph

Use a synthetic 48 kHz mono buffer lasting exactly one second. Include an
impulse at a known sample position. For tests of transcript handling, inject
recognition results instead of asking a model to recognize the impulse.

| Stage | What to vary | What to check |
| --- | --- | --- |
| [Capture](../web/src/lib/mic-vad.ts) · R01 | Feed the same signal as one block, 128-sample blocks and irregular chunks. Repeat at 44.1 and 16 kHz. | Accounting for any buffered tail, one second yields 16,000 samples. The impulse and frame offsets stay aligned across runs. Keep fractional resampling state per stream. |
| [Transport](../web/src/graph/frames.ts) · R02 | Send a segment to a remote recognizer, reorder revisions, then reconnect. | The source, segment, revision and original offset survive the hop. A gap is distinguishable from recorded silence. |
| [Two-pass recognition](../web/src/graph/sink-revisions.ts) · R03 | Two recognizers each emit segment 1. Deliver a provisional result, its replacement and the same final again. Repeat in reverse arrival order. | The sink ends with one final per recognizer. A late provisional cannot resurrect a row. Preserve legitimate repetition in a new segment. |
| [Translation and playback](../web/src/graph/runtime.ts) · R02, R05 | Simulate an unavailable translator, a rejected request, then a successful translation. Stop with a second audio buffer queued. | A fallback retains its source language. A successful translation carries its target language. Stopping releases playback and prevents queued buffers from starting. |

Run the existing web tests from a checkout with dependencies installed.

```sh
cd web
node node_modules/vitest/vitest.mjs run src/__tests__/{mic-vad,distributed,transcript-revision,sink-revisions,translate-distributed,zipformer-bench}.test.ts
```

These suites cover parts of the path. Passing them alone does not establish
physical device latency, acoustic echo rejection or offline operation.

## Check what leaves the device

The [signal table](../web/src/graph/signal.ts) describes a transcript as JSON.
[The serializer](../web/src/graph/frames.ts) can include the original PCM in
`samplesPcm16B64`. The [distributed tests](../web/src/__tests__/distributed.test.ts)
exercise that behavior. Inspect payloads at the transport boundary when adding
a new route. A text label alone gives no assurance about audio transfer.

| Proposed scope | Acceptance test |
| --- | --- |
| Device only · R02, R06 | Attach a peer, edit a route and restart with missing assets. No signaling, model fetch or media transmission occurs. Report missing components locally. |
| Text only · R01, R06 | Use a nonempty audio fixture. Preserve the text and revision fields while omitting both PCM16 and legacy Float32 audio fields. Repeat after reconnecting. |
| Explicit audio sharing · R02 | Verify the existing audio round trip with a known signal, including the last short block. Test loss and reconnection separately from the text path. |

The [voiceprint SDK](../packages/voiceprint-web/README.md) supports advisory
matching. Keep permission to enroll a personal synthesis voice separate.
For any future profile feature, revoke access during playback, reload another
tab and restart the application. Verify that no reference audio, derived
profile or queued output can be reused after revocation.

## Preserve the original recording

The [file store](../web/src/graph/file-store.ts) retains the dropped file on
the local device. The graph's `file-audio` handler makes a mono 16 kHz signal
for recognition. Keep full-band analysis and editing on a separate copy of
the original. Use only synthetic or expressly authorized fixtures.

- **Sound events · R04.** Feed a tone, a silent interval, overlapping signals
  and a missing block through a bounded analysis queue. Distinguish silence,
  unknown labels and missing input. Preserve simultaneous intervals on the
  source sample clock. Slowing analysis must leave recognition cadence intact.
- **Editable scores · R07.** Build on the [notation backlog](../TODO.md#humming-beatbox-and-notation-backlog)
  and the [Patchbay demo](../demos/patchbay/src.html). Round-trip a small
  original event fixture through the score editor. Check note lengths, rests,
  tempo changes, locked edits, channel separation and note release on stop.
- **Pitch and alignment · R08.** Compare a candidate pitch tracker with
  Patchbay's `trackPitch` on a tone followed by rests and noise. Mark uncertain
  intervals explicitly. Preserve manual timing edits and leave unmatched
  supplied lyrics unresolved. Verify that the original file stays byte-identical.

## Verify offline behavior and timing · R09, R10

Test the graph and standalone dictation separately. The graph
[build](../web/vite.config.ts) removes bundled WASM assets, and its
[SenseVoice provider](../web/src/providers/stt/sensevoice.ts) references a CDN.
The [dictation build](../web/dictation.build.ts) packages its own assets.
The [offline browser test](../tab-dictation/tests/offline-browser.mjs)
exercises `/` and `/dictation/`. It does not exercise `/graph/`.

1. **Restart offline.** From a buildable checkout, run `bun run preview:fresh` in `web`. Open
   `http://localhost:5185/graph/?local` in a fresh persistent profile. Select
   a file source, provision the chosen models and runtime, and verify service
   worker control. Close the browser and block external networking. Reopen
   the same profile, reselect the fixture and verify the expected output.
   Check attempted requests as well as successful ones. Report signaling,
   peer fallback and any unplanned external request as failures.
2. **Remove an asset.** In the test profile, remove one model, tokenizer or
   runtime asset at a time. Expect an actionable unavailable state with no
   silent provider switch. Restore the profile between cases.
3. **Time one component.** Start `bun run dev` from `web`. In the graph's
   browser console, run `await otojiBench.runZipformerBench({backend: "wasm", chunks: 100})`.
   Record the exact export, runtime, backend, first load, median and p95.
   Reject nonfinite output before interpreting timings. At the reviewed
   revision the [benchmark](../web/src/bench/zipformer-bench.ts) uses random
   features and a different export from the [streaming provider](../web/src/providers/stt/zipformer.ts).
4. **Time the complete graph.** Replay a fixed input at capture cadence.
   Separate cold startup from 100 warm utterances and a 30-minute continuous
   run. Measure onset to first changed caption, speech end to final, endpoint
   to final, queue delay, jitter, peak memory and lost frames. Compute real-time
   factor as total processing time, including repeated decoding, divided by
   unique audio duration.

For a first interactive trial, try a sustained real-time factor of at most
0.7, p95 chunk processing below the chunk interval, p95 endpoint-to-final
latency at most 500 ms, zero dropped speech frames and no growing backlog.
Report results by device, build, model and backend. Record missing metrics
as unavailable. These trial thresholds still need calibration on real devices.
