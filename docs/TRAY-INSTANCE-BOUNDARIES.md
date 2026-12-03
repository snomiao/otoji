# Tray instance boundaries and explicit test policy

This change is stacked above the external-trigger PR. It prepares instance
boundaries for review; it does not authorize or prove a live application test.
The existing `7bb9fc1` app artifact predates these boundaries and must not be used
as an isolated test build.

## Implemented boundaries

- Status, stop, restart and PTT control refer only to the tray's retained child
  handle. No `pgrep`, global `pkill`, PID discovery or signal fallback remains.
- The listen child has an instance-specific Unix stream endpoint. Before sending
  a control line, the tray checks that the child is alive and uses macOS
  `LOCAL_PEERPID` to verify the connected peer matches that child. A stale path,
  missing child or mismatched peer fails without contacting other listeners.
- Tray datagrams use the explicitly selected `--socket` when supplied. Binding
  never unlinks an existing endpoint. Occupied or stale/ambiguous endpoints
  cause startup to return before capture/AppKit initialization; stale endpoint
  cleanup is an explicit followup, not an automatic takeover. Socket mode is 0600.
- Production retains its default pipeline, automatic listening and continuous
  mode. The intentional control change is that external listeners are no longer
  discovered, stopped or signalled. Callers must address the owning instance.

## Explicit test mode

Test mode requires all three options: `--test-mode`, `--data-dir` and `--socket`.
Both paths must be absolute; the socket must be directly inside the selected
nonproduction data directory. The data directory must be canonical, and neither
client nor server accepts a symlink alias for the test endpoint. It does not
fall back to production paths. Send-only use does not create a directory.

Test mode rejects execution inside any app bundle. A future test session must
use the unbundled executable directly, not `open -b`, Spotlight, or the installed
production bundle ID. This avoids claiming that a separate data directory alone
isolates LaunchServices identity or permissions. It also requires the sibling
`otoji` executable rather than falling back to PATH.

The capture guard starts closed, regardless of the saved pipeline. Permission
grants, config edits, VAD restarts, supervisor ticks and reloads cannot arm it.
An explicit `on`, enabling `toggle`, `ptt-start`, or Start menu action arms it.
Each capture task carries an authorization generation: a later trigger cannot
reauthorize a delayed mic task from an earlier, released segment.
`off` and Stop revoke it. In test mode `ptt-end` revokes capture and supervision;
the mic pump drops its stream/stdin without needing another audio frame, and
queued final events may drain. The actual capture loop serializes device open
with revocation on one lifecycle lock, uses nonblocking frame reads, and waits
on a cancellable condition variable capped at 10 ms when no frames arrive.
Test-mode pipe writes are nonblocking too; backpressure stops capture visibly.
The lock prevents an open after completed revocation; native device open/drop
latency remains OS-dependent and is not a hard real-time guarantee. A new explicit start replaces only a retained child still draining.
Final-event delivery and rapid repeated-trigger timing still need acceptance.

Test mode installs no global hotkey tap, does not start a wake-word spotter,
does not automatically request OS permissions, migrate settings, load dotenv
credentials, unload the production LaunchAgent, or resolve any LLM provider.
All LLM routes, including local/auto routes, fail before credential resolution.
The child skips dotenv loading too. `OTOJI_STT_ONLY` remains an audio-output
control, not a substitute for this capture/cloud guard.

These options are not a launch instruction. Existing-instance uncertainty,
permission identity and conflicting installed applications must be resolved by
the person owning the single live test session before it starts.

## Offline evidence and limits

`tray_instance` tests use mock processes and injected control delivery. They
cover absent/exited/unrelated children, verified versus wrong peer PIDs, explicit
endpoint arguments, production continuous-mode preservation, and a test guard
that remains closed across permission/reload/restart scenarios. The same
capture-loop core used by the mic pump is tested with delayed/in-flight opens,
a non-Send mock device receiving zero frames, and release cancellation. The
Toggle dispatcher uses actual test capture state, so the first tap after a PTT
release starts capture even when the saved mic row is still enabled. No test launches
an app, opens a microphone, stops a real process or calls an LLM.

`test/tray-acceptance.json` preserves the synthetic cursor/track contract.
Its cursor and dual-track cases are specifications, not passing implementation
tests. Compile checks validate the macOS peer-PID integration; the native peer
query, AppKit feedback, OS permission identity and real lifecycle timing have
not been exercised in a running tray.

## Separate followup: exactly-once focused cursor output

Keep cursor insertion as a required output, alongside captions/notes.

1. At an explicit dictation trigger, capture a target containing the foreground
   process, focused accessibility element and selection. Do not move focus to
   the tray. Reject an unavailable/changed target visibly; do not redirect text
   to whichever app is focused later.
2. Give each session/segment a stable ID. A single sink consumes a committed
   `ptt_final` once. Partials, repeated finals and `ptt_upgrade` must not insert
   additional text. Preserve Unicode and punctuation through one insertion API;
   clipboard contents are not the transcript destination.
3. Use an injected target adapter for offline tests: the fixture text inserts
   once, duplicate delivery is ignored, target changes fail visibly, and a
   failed insertion is not silently retried into another application. Decide
   how failed acknowledgments are represented before retrying an insertion.
4. In the separately authorized live session, test an unrelated editor at a
   known caret, with no focus theft. Do not describe captions or note storage
   as cursor parity. Review any fallback that changes clipboard/selection.

## Separate followup: independent mic and system streams

Keep both streams and source-tagged retained output. Do not mute/suppress mic
when system capture becomes active, and do not replace two streams with a mix.

1. Introduce `SourceId::{Mic, System}` plus session, segment and timebase fields
   on transcript events. Each source owns its capture and ASR lifecycle.
2. Route independent streams through bounded queues. Restart/failure of one
   source must not stop, replace or relabel the other. Preserve timestamps and
   source IDs in retained transcripts and downstream events.
3. Select an explicit system capture backend/device. A `system` alias selecting
   one virtual input is not two-source capture. OS permission and backend
   availability need a separate preflight; failure must be visible.
4. Reuse synthetic fixture events to test concurrent delivery, interleaving,
   source failure, bounded pressure and continued mic output while system is
   active. Specify which source/trigger routes to the cursor sink explicitly;
   retain each source's transcript regardless of cursor routing.
5. Validate real simultaneous capture in the one authorized session without
   playing output audio. Source implementation and these live checks remain
   unfinished; this boundary PR does not claim feature parity or release.
