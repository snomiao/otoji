# Correlated dictation attempts

A dictation trigger freezes one target through an injected adapter and allocates
a stable segment ID. Only a matching `mic` `ptt_final` may consume that target.
Continuous/system finals, partials and upgrades never type. An old/missing ID
cannot borrow the next target. The target is consumed before the insertion
attempt, including an ambiguous failure; unknown outcomes are never retried.
This is an at-most-once attempt contract, not proof of exactly-once native text
delivery. Confirmation requires observable evidence from the adapter.

The adapter snapshots and revalidates process incarnation, focused element,
selection and document state. It must recheck at its mutation boundary. The
neutral core and fixtures implement dedupe/fail-closed behavior; no native
insertion mechanism is selected or invoked here. Native PID event routing still
has a query/post focus race. Whole-value AX replacement has separate formatting
and undo consequences. Neither is an automatic fallback for the other.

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

Native target capture/insertion, actual app delivery, identity timing and
end-to-end cursor acceptance remain unfinished until the insertion contract
is selected and its adapter is implemented and reviewed.
