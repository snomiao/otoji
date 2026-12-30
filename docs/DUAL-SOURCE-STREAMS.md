# Independent mic and system streams

This followup stacks on the guarded cursor implementation. It keeps production
continuous mic mode and adds an independently controlled local system source.
Nothing starts the system source during startup or configuration reload.

## Commands and ownership

The tray menu and the existing explicit tray socket accept `sys-on` and
`sys-off`. They affect only the system source. Existing mic toggle/PTT controls
retain their scope. System start requires sibling `otoji` and
`otoji-system-audio` executables. The helper uses native ScreenCaptureKit on
macOS 13+, preflights existing screen-capture access, and refuses to request a
grant. It selects a display filter for system audio, excludes its own process,
and disables microphone capture where that API exists. It does not change an
audio device, install a driver, or play audio.

Each source owns its input task, cancellation token, reader identity, ASR child,
session key, and queue. The system recognizer is explicitly SenseVoice with one
worker thread, no polish/translate/TTS arguments, a fresh private data directory,
and dotenv loading disabled. It has no automatic cloud fallback. Local model
availability and download behavior remain those of the existing SenseVoice CLI.
Starting the system source never suspends the mic or starts a second mic input.

The system helper produces 48 kHz stereo framework buffers, converted to 16 kHz
mono signed PCM by AVAudioConverter. Its stdout protocol is `OSAR` readiness,
then bounded `OSA1` packets containing little-endian host nanoseconds, sample
count, and PCM. Readiness means native capture started, not successful ASR.
Packets, pipe reads and event queues are bounded; overload fails the affected
source visibly instead of silently dropping samples. Native timing, conversion
and overload behavior still require an explicitly arranged live test.

## Lifecycle and retained output

The scheduler polls sources in bounded round-robin order. States are stopped,
starting, running, draining and failed. Explicit stop revokes source input and
allows up to 30 seconds for ASR finals; timeout stops only its retained child.
EOF and reader errors revoke the run's fresh cancellation token even if no
frames arrive or the UI scheduler stalls. The scheduler also closes owned
resources on EOF. Mic EOF preserves the existing production supervision intent.
An old reader cannot cancel a new run. The helper checks only its own parent
relationship and exits if its owning tray disappears. No process discovery,
global signal, global keyboard event, clipboard fallback, or mic muting is added.

Both real readers use a 65,536-byte JSON event limit before parsing, captioning
or retention. Oversized, malformed or unterminated output fails visibly. Final
text is checked again before append. Events retain immutable source/session
identity, including late finals from a replaced mic reader.

The extra journal is disabled by default. To keep both sources in one file,
enable it in Settings or set `"source_journal": true` in `config.json` and
restart the tray. This option is read once at startup. Disabling it and
restarting stops appends and leaves any existing file in place. The
system recognizer emits caption events only. It never creates independent
audio, subtitle or note files, even when the text journal is enabled.

`source-transcripts.jsonl` is an append-only local journal opened with mode 0600
and no symlink following. Each final record carries `source` (`mic` or `sys`),
`session`, a shared monotonic `epoch_ns`, receipt `observed_ns`,
`observed_input_frames`, `sample_rate`, event `kind`, optional `segment_id`, and
`text`. The frame counter is input observed by the writer, not word timing or a
claim that ASR consumed every frame. The journal is local retained output;
existing mic notes remain compatible. Source failures have retained error
records when storage is available and visible source-specific notices. Mic and
system captions are separate state channels. System, continuous and upgraded
finals never enter the cursor sink; only explicitly armed mic PTT raw finals do.

## Offline verification and remaining evidence

Generated PCM transport tests cover fragmentation, timestamps, corruption,
truncation and bounds. Mock source tests cover concurrent mic output after
system start, source failure isolation, final draining, timeout, stale events,
EOF cleanup, no-frame reader cancellation and bounded/unterminated event reads.
Capture-policy tests include production per-run cancellation without changing
continuous-mode eligibility. CI compiles and links Rust binaries and the Swift
helper without executing any of them.

Build only: `bash scripts/build-system-audio.sh /absolute/output/path`.
The app packaging script copies the compiled helper next to the existing CLI;
packaging/install/signing is not part of the offline validation.

No real SCK capture/resampling, permission identity, native input posting,
observed target insertion, simultaneous hardware capture, shutdown OS latency,
UI layout, or real transcript retention has been exercised for this change.
Compilation and mock results do not constitute end-to-end acceptance.
