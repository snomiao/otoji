# Correlated dictation attempts

Cursor output is off by default. Enable the PTT insertion checkbox in the
macOS settings or set `"ptt_cursor": true` in the tray's `config.json`.
Without that opt-in the tray skips the editor snapshot and native input
entirely. Toggling this option affects the next explicit PTT start.

A dictation trigger freezes one target through an injected adapter and allocates
a stable segment ID. Only a matching `mic` `ptt_final` may consume that target.
Continuous/system finals, partials and upgrades never type. An old/missing ID
cannot borrow the next target. The target is consumed before the insertion
attempt, including an ambiguous failure; unknown outcomes are never retried.
This is an at-most-once attempt contract, not proof of exactly-once native text
delivery. Confirmation requires observable evidence from the adapter.

The macOS adapter snapshots process incarnation, focused AX element, selection
and readable document state. It rejects unsupported roles, unreadable security
subroles and secure fields before reading text. A snapshot failure disables
only cursor output: the independent PTT segment/capture request and source-tagged
transcript output remain enabled, with a visible cursor-unavailable notice.

The selected native contract posts Unicode key events to the captured PID only.
Every batch revalidates that process incarnation, frozen element, selection and
expected value. The native adapter rechecks at the posting boundary; it never
activates focus, posts globally, changes the clipboard or replaces AXValue.
This deliberately retains the accepted non-atomic query/post focus race.

Batches do not split UTF-16 surrogate pairs. Before the next batch, the state
machine must observe the predicted value and collapsed caret at the same target.
An unexpected state or a 500 ms observation timeout stops the attempt as unknown;
no retry or rollback occurs. Target reads are bounded to four million UTF-16
units and queued transcript payloads to 1 MiB. Native calls and real editor
latencies remain unverified; those limits do not imply a hard OS deadline.

Only explicit mic PTT commands and the PTT hotkey arm a cursor target. Wake-word
segments use a separate origin marker and no cursor ID, so they cannot inherit
an earlier explicit target. Continuous/system finals and upgrades never type.

## PTT identity and ordering

`PTT_START <segment-id>` accepts a bounded ASCII identifier. Legacy `PTT_START`
remains accepted but produces an uncorrelated final, which cannot type through
the frozen-target sink. `ptt_final.segment_id` is optional in JSON; old JSON
remains readable. Rust callers constructing `AsrEvent::PttFinal` must supply
`segment_id: None` when they do not have an identity.

Socket controls use a bounded FIFO while the ASR worker is not yet available.
The FIFO is flushed before audio/EOF forwarding starts and when commands are
accepted, preserving start/end ordering during lazy model loading. A duplicate
start must not reset the active segment's identity or audio buffer. Empty
pre-audio cancellation completes the same ID without an insertion.

The verified-child socket returns `QUEUED` for accepted controls. This is queue
acceptance only, not microphone readiness, recorded speech or transcription
success. The tray waits for that bounded reply before treating control delivery
as accepted. Missing/rejected replies fail without retry inside the handshake.
This ordering prevents an acknowledged End from being overtaken by pipe EOF.
Legacy clients may ignore the reply.

## Offline checks

Tests inject target/process identity changes, changed focus/selection/value,
a mutation-boundary change, duplicate/stale finals, system and continuous
results, upgrades, empty results, Unicode/punctuation and an ambiguous write.
They also exercise control FIFO ordering, lazy-worker retry, queue bounds,
reply ambiguity and legacy/final JSON compatibility. No real target, keyboard,
clipboard, microphone, system audio, external process or LLM is used.

The adapter is wired but has only been compiled/linked and statically reviewed.
No AX target was read, native event posted, app launched or real capture run in
validation. Real editor support, native observed state, OS timing, rapid repeated
trigger final draining and end-to-end delivery remain unverified.
