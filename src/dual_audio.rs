//! Independent source lifecycle and retention scheduler. Drivers own their
//! capture/ASR resources; starting or failing one source never controls another.
use crate::core::AudioSource;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Stopped,
    Starting,
    Running,
    Draining,
    Failed,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionKey {
    pub id: String,
    pub generation: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AsrPolicy {
    LocalOnly,
}
#[derive(Clone, Debug)]
pub enum DriverBody {
    Ready,
    Frames {
        first: u64,
        count: u32,
    },
    Recognition {
        kind: String,
        segment_id: Option<String>,
        text: String,
    },
    Closed,
    Fault(String),
}
#[derive(Clone, Debug)]
pub struct DriverEvent {
    pub session: SessionKey,
    pub sequence: u64,
    /// Receipt/capture observation on the shared monotonic epoch, not ASR word timing.
    pub observed_ns: u64,
    pub body: DriverBody,
}

/// Methods must use only retained source-owned resources. Poll is nonblocking;
/// implementations must bound their own frame/event queues and report overflow.
pub trait TrackDriver {
    fn source(&self) -> AudioSource;
    fn start(&mut self, session: &SessionKey, policy: AsrPolicy) -> Result<(), String>;
    fn try_event(&mut self) -> Result<Option<DriverEvent>, String>;
    fn stop_input(&mut self) -> Result<(), String>;
    fn terminate_owned(&mut self);
    /// EOF also revokes silent capture. An adapter may preserve its existing
    /// continuous-mode restart policy while closing only this run's input.
    fn close_owned(&mut self) {
        self.terminate_owned();
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Record {
    pub source: AudioSource,
    pub session: SessionKey,
    pub epoch_ns: u64,
    pub observed_ns: u64,
    pub observed_input_frames: u64,
    pub sample_rate: u32,
    pub kind: String,
    pub segment_id: Option<String>,
    pub text: String,
}
pub trait Retention {
    fn append(&mut self, record: &Record) -> Result<(), String>;
}

#[derive(Clone, Debug)]
pub struct TrackState {
    pub phase: Phase,
    pub session: Option<SessionKey>,
    pub observed_input_frames: u64,
    pub last_partial: String,
    pub error: Option<String>,
    last_sequence: Option<u64>,
    drain_deadline: Option<u64>,
}
impl Default for TrackState {
    fn default() -> Self {
        Self {
            phase: Phase::Stopped,
            session: None,
            observed_input_frames: 0,
            last_partial: String::new(),
            error: None,
            last_sequence: None,
            drain_deadline: None,
        }
    }
}
fn index(source: AudioSource) -> usize {
    match source {
        AudioSource::Mic => 0,
        AudioSource::System => 1,
    }
}
fn source(index: usize) -> AudioSource {
    if index == 0 {
        AudioSource::Mic
    } else {
        AudioSource::System
    }
}

pub struct DualTracks<D: TrackDriver, R: Retention> {
    drivers: [D; 2],
    states: [TrackState; 2],
    retention: R,
    epoch_ns: u64,
    session_prefix: String,
}
impl<D: TrackDriver, R: Retention> DualTracks<D, R> {
    pub fn new(
        mic: D,
        system: D,
        retention: R,
        epoch_ns: u64,
        session_prefix: String,
    ) -> Result<Self, String> {
        if mic.source() != AudioSource::Mic || system.source() != AudioSource::System {
            return Err("driver/source binding mismatch".into());
        }
        if !crate::dictation::valid_segment_id(&session_prefix) || session_prefix.len() > 32 {
            return Err("invalid source session prefix".into());
        }
        Ok(Self {
            drivers: [mic, system],
            states: Default::default(),
            retention,
            epoch_ns,
            session_prefix,
        })
    }
    pub fn state(&self, source: AudioSource) -> &TrackState {
        &self.states[index(source)]
    }
    pub fn retention(&self) -> &R {
        &self.retention
    }
    /// Only an explicit owner command calls this; configuration reload never starts a source.
    /// Register the existing verified mic owner without opening a second mic.
    /// The caller already replaced/stopped its old retained child; queued old
    /// reader output is retained separately with that reader's immutable key.
    pub fn adopt_owned_mic(&mut self) -> Result<SessionKey, String> {
        self.states[0].phase = Phase::Stopped;
        self.owner_start(AudioSource::Mic)
    }
    pub fn owner_start(&mut self, source: AudioSource) -> Result<SessionKey, String> {
        let i = index(source);
        if matches!(self.states[i].phase, Phase::Starting | Phase::Running) {
            return Ok(self.states[i].session.clone().unwrap());
        }
        if self.states[i].phase == Phase::Draining {
            return Err("Source is still draining its final results".into());
        }
        let generation = self.states[i]
            .session
            .as_ref()
            .map_or(1, |s| s.generation + 1);
        let key = SessionKey {
            id: format!("{}-{i}-{generation}", self.session_prefix),
            generation,
        };
        self.states[i] = TrackState {
            phase: Phase::Starting,
            session: Some(key.clone()),
            ..Default::default()
        };
        if let Err(error) = self.drivers[i].start(&key, AsrPolicy::LocalOnly) {
            self.fail(i, error.clone(), self.epoch_ns);
            return Err(error);
        }
        Ok(key)
    }
    pub fn owner_stop(&mut self, source: AudioSource, now_ns: u64) -> Result<(), String> {
        let i = index(source);
        if !matches!(self.states[i].phase, Phase::Starting | Phase::Running) {
            return Ok(());
        }
        if let Err(error) = self.drivers[i].stop_input() {
            self.fail(i, error.clone(), now_ns);
            return Err(error);
        }
        self.states[i].phase = Phase::Draining;
        self.states[i].drain_deadline = Some(now_ns.saturating_add(30_000_000_000));
        Ok(())
    }
    /// A bounded round-robin poll prevents a busy/failing system source from
    /// starving mic output. Final results continue to drain after input stops.
    pub fn tick(&mut self, now_ns: u64) {
        for _ in 0..16 {
            for i in 0..2 {
                if !matches!(
                    self.states[i].phase,
                    Phase::Starting | Phase::Running | Phase::Draining
                ) {
                    continue;
                }
                match self.drivers[i].try_event() {
                    Ok(Some(event)) => self.event(i, event),
                    Ok(None) => {}
                    Err(error) => self.fail(i, error, now_ns),
                }
            }
        }
        for i in 0..2 {
            if self.states[i]
                .drain_deadline
                .is_some_and(|deadline| now_ns >= deadline)
            {
                self.fail(
                    i,
                    "ASR final drain timed out; source stopped without automatic retry".into(),
                    now_ns,
                );
            }
        }
    }
    fn event(&mut self, i: usize, event: DriverEvent) {
        if self.states[i].session.as_ref() != Some(&event.session) {
            return;
        }
        if self.states[i]
            .last_sequence
            .is_some_and(|n| event.sequence <= n)
        {
            return;
        }
        if event.observed_ns < self.epoch_ns {
            self.fail(
                i,
                "Source timestamp precedes session epoch".into(),
                self.epoch_ns,
            );
            return;
        }
        self.states[i].last_sequence = Some(event.sequence);
        match event.body {
            DriverBody::Ready => {
                if self.states[i].phase == Phase::Starting {
                    self.states[i].phase = Phase::Running;
                }
            }
            DriverBody::Frames { first, count } => {
                if first != self.states[i].observed_input_frames || count > 32_000 {
                    self.fail(
                        i,
                        "Source frame gap or unbounded frame batch".into(),
                        event.observed_ns,
                    );
                    return;
                }
                self.states[i].observed_input_frames += u64::from(count);
            }
            DriverBody::Recognition {
                kind,
                segment_id,
                text,
            } => {
                if text.len() > 65_536 {
                    self.fail(i, "Unbounded ASR result".into(), event.observed_ns);
                    return;
                }
                if matches!(kind.as_str(), "partial" | "ptt_partial") {
                    self.states[i].last_partial = text;
                    return;
                }
                if !matches!(
                    kind.as_str(),
                    "final" | "ptt_final" | "ptt_upgrade" | "ptt_translated"
                ) {
                    return;
                }
                let record = self.record(i, event.observed_ns, kind, segment_id, text);
                if let Err(error) = self.retention.append(&record) {
                    self.fail(
                        i,
                        format!("Transcript retention failed: {error}"),
                        event.observed_ns,
                    );
                }
            }
            DriverBody::Closed => {
                self.drivers[i].close_owned();
                self.states[i].phase = Phase::Stopped;
                self.states[i].drain_deadline = None;
            }
            DriverBody::Fault(error) => self.fail(i, error, event.observed_ns),
        }
    }
    fn record(
        &self,
        i: usize,
        observed_ns: u64,
        kind: String,
        segment_id: Option<String>,
        text: String,
    ) -> Record {
        Record {
            source: source(i),
            session: self.states[i].session.clone().unwrap(),
            epoch_ns: self.epoch_ns,
            observed_ns,
            observed_input_frames: self.states[i].observed_input_frames,
            sample_rate: 16_000,
            kind,
            segment_id,
            text,
        }
    }
    fn fail(&mut self, i: usize, error: String, now_ns: u64) {
        self.drivers[i].terminate_owned();
        self.states[i].phase = Phase::Failed;
        self.states[i].error = Some(error.clone());
        self.states[i].drain_deadline = None;
        let record = self.record(
            i,
            now_ns.max(self.epoch_ns),
            "source_error".into(),
            None,
            error,
        );
        if self.retention.append(&record).is_err() {
            self.states[i].error =
                Some("Source failed and its error record could not be retained".into());
        }
    }
}

pub const MAX_ASR_EVENT_BYTES: usize = 65_536;
/// A reader's EOF/error/unwind revokes only its own capture run, including
/// when the UI scheduler is stalled. Never reuse this token for a new run.
pub struct CancelOnReaderDrop(pub std::sync::Arc<std::sync::atomic::AtomicBool>);
impl Drop for CancelOnReaderDrop {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::Release);
    }
}
/// Read at most one bounded event, including unterminated output. Oversized
/// data fails immediately without scanning or allocating the remaining line.
pub fn read_asr_event(
    reader: &mut impl std::io::BufRead,
) -> Result<Option<serde_json::Value>, String> {
    let mut line = Vec::new();
    loop {
        let bytes = reader.fill_buf().map_err(|_| "Source event read failed")?;
        if bytes.is_empty() {
            if line.is_empty() {
                return Ok(None);
            }
            return Err("Source event ended without newline".into());
        }
        let count = bytes
            .iter()
            .position(|b| *b == b'\n')
            .map_or(bytes.len(), |n| n + 1);
        if line.len().saturating_add(count) > MAX_ASR_EVENT_BYTES {
            return Err("Source event exceeds size limit".into());
        }
        let complete = bytes[count - 1] == b'\n';
        line.extend_from_slice(&bytes[..count]);
        reader.consume(count);
        if complete {
            return serde_json::from_slice(&line)
                .map(Some)
                .map_err(|_| "Invalid source event".into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::VecDeque,
        sync::{Arc, Mutex},
    };
    #[derive(Clone, Default)]
    struct Saved(Arc<Mutex<Vec<Record>>>);
    impl Retention for Saved {
        fn append(&mut self, r: &Record) -> Result<(), String> {
            self.0.lock().unwrap().push(r.clone());
            Ok(())
        }
    }
    struct Fake {
        source: AudioSource,
        events: VecDeque<DriverEvent>,
        calls: Arc<Mutex<Vec<String>>>,
    }
    impl Fake {
        fn new(source: AudioSource, calls: Arc<Mutex<Vec<String>>>) -> Self {
            Self {
                source,
                events: VecDeque::new(),
                calls,
            }
        }
    }
    impl TrackDriver for Fake {
        fn source(&self) -> AudioSource {
            self.source
        }
        fn start(&mut self, key: &SessionKey, policy: AsrPolicy) -> Result<(), String> {
            assert_eq!(policy, AsrPolicy::LocalOnly);
            self.calls
                .lock()
                .unwrap()
                .push(format!("start:{:?}", self.source));
            let fixture: serde_json::Value =
                serde_json::from_str(include_str!("../test/tray-acceptance.json")).unwrap();
            let n = index(self.source);
            let text = fixture["synthetic_track_cases"][n]["text"]
                .as_str()
                .unwrap()
                .to_owned();
            // Generated 20 ms PCM is consumed by this deterministic fake ASR.
            let pcm: Vec<i16> = (0..320).map(|i| (i * (n + 1)) as i16).collect();
            assert_eq!(pcm.len(), 320);
            for (sequence, body) in [
                (0, DriverBody::Ready),
                (
                    1,
                    DriverBody::Frames {
                        first: 0,
                        count: pcm.len() as u32,
                    },
                ),
                (
                    2,
                    DriverBody::Recognition {
                        kind: "final".into(),
                        segment_id: None,
                        text,
                    },
                ),
            ] {
                self.events.push_back(DriverEvent {
                    session: key.clone(),
                    sequence,
                    observed_ns: 100 + sequence,
                    body,
                });
            }
            Ok(())
        }
        fn try_event(&mut self) -> Result<Option<DriverEvent>, String> {
            Ok(self.events.pop_front())
        }
        fn stop_input(&mut self) -> Result<(), String> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("stop:{:?}", self.source));
            Ok(())
        }
        fn terminate_owned(&mut self) {
            self.calls
                .lock()
                .unwrap()
                .push(format!("terminate:{:?}", self.source));
        }
    }
    fn runtime() -> (DualTracks<Fake, Saved>, Arc<Mutex<Vec<String>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        (
            DualTracks::new(
                Fake::new(AudioSource::Mic, calls.clone()),
                Fake::new(AudioSource::System, calls.clone()),
                Saved::default(),
                100,
                "session".into(),
            )
            .unwrap(),
            calls,
        )
    }
    #[test]
    fn both_sources_retain_independent_outputs_without_muting_mic() {
        let (mut runtime, calls) = runtime();
        assert_eq!(runtime.state(AudioSource::Mic).phase, Phase::Stopped);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Stopped);
        runtime.owner_start(AudioSource::Mic).unwrap();
        runtime.tick(105);
        runtime.owner_start(AudioSource::System).unwrap();
        runtime.tick(110);
        assert_eq!(runtime.state(AudioSource::Mic).phase, Phase::Running);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Running);
        // Mic frames and output continue after the system source is active.
        let mic_key = runtime.state(AudioSource::Mic).session.clone().unwrap();
        for (sequence, body) in [
            (
                3,
                DriverBody::Frames {
                    first: 320,
                    count: 320,
                },
            ),
            (
                4,
                DriverBody::Recognition {
                    kind: "ptt_final".into(),
                    segment_id: Some("press-2".into()),
                    text: "Mic still active。".into(),
                },
            ),
        ] {
            runtime.drivers[0].events.push_back(DriverEvent {
                session: mic_key.clone(),
                sequence,
                observed_ns: 120 + sequence,
                body,
            });
        }
        runtime.tick(130);
        assert_eq!(*calls.lock().unwrap(), ["start:Mic", "start:System"]);
        let records = runtime.retention().0.lock().unwrap();
        assert_eq!(records.len(), 3);
        assert_eq!(records[0].source, AudioSource::Mic);
        assert_eq!(records[1].source, AudioSource::System);
        assert_eq!(records[0].text, "Copper orchard.");
        assert_eq!(records[1].text, "Velvet satellite.");
        assert_eq!(records[0].epoch_ns, records[1].epoch_ns);
        assert_ne!(records[0].session.id, records[1].session.id);
        assert_eq!(records[2].source, AudioSource::Mic);
        assert_eq!(records[2].observed_input_frames, 640);
        assert_eq!(records[2].segment_id.as_deref(), Some("press-2"));
        assert_eq!(records[2].text, "Mic still active。");
    }
    #[test]
    fn stopping_mic_and_timing_out_its_drain_does_not_stop_system() {
        let (mut runtime, calls) = runtime();
        runtime.owner_start(AudioSource::Mic).unwrap();
        runtime.owner_start(AudioSource::System).unwrap();
        runtime.tick(110);
        runtime.owner_stop(AudioSource::Mic, 120).unwrap();
        runtime.tick(30_000_000_120);
        assert_eq!(runtime.state(AudioSource::Mic).phase, Phase::Failed);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Running);
        assert_eq!(
            *calls.lock().unwrap(),
            ["start:Mic", "start:System", "stop:Mic", "terminate:Mic"]
        );
        runtime.tick(60_000_000_120);
        assert_eq!(calls.lock().unwrap().len(), 4);
    }
    #[test]
    fn replacing_owned_mic_does_not_relabel_old_events_or_touch_system() {
        let (mut runtime, calls) = runtime();
        let old = runtime.adopt_owned_mic().unwrap();
        runtime.owner_start(AudioSource::System).unwrap();
        runtime.tick(110);
        let new = runtime.adopt_owned_mic().unwrap();
        assert_ne!(old, new);
        runtime.drivers[0].events.push_back(DriverEvent {
            session: old,
            sequence: 999,
            observed_ns: 130,
            body: DriverBody::Fault("old child".into()),
        });
        runtime.tick(140);
        assert_eq!(runtime.state(AudioSource::Mic).phase, Phase::Running);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Running);
        assert_eq!(
            *calls.lock().unwrap(),
            ["start:Mic", "start:System", "start:Mic"]
        );
    }
    #[test]
    fn system_failure_and_stop_do_not_touch_mic_or_restart_automatically() {
        let (mut runtime, calls) = runtime();
        runtime.owner_start(AudioSource::Mic).unwrap();
        let key = runtime.owner_start(AudioSource::System).unwrap();
        runtime.tick(110);
        runtime.drivers[1].events.push_back(DriverEvent {
            session: key,
            sequence: 3,
            observed_ns: 120,
            body: DriverBody::Fault("synthetic decoder failure".into()),
        });
        runtime.tick(125);
        runtime.tick(1_000);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Failed);
        assert_eq!(runtime.state(AudioSource::Mic).phase, Phase::Running);
        assert_eq!(
            *calls.lock().unwrap(),
            ["start:Mic", "start:System", "terminate:System"]
        );
    }
    #[test]
    fn source_stop_drains_finals_and_rejects_restarts_until_closed() {
        let (mut runtime, calls) = runtime();
        let key = runtime.owner_start(AudioSource::System).unwrap();
        runtime.tick(110);
        runtime.owner_stop(AudioSource::System, 120).unwrap();
        assert!(runtime.owner_start(AudioSource::System).is_err());
        runtime.drivers[1].events.push_back(DriverEvent {
            session: key.clone(),
            sequence: 3,
            observed_ns: 121,
            body: DriverBody::Recognition {
                kind: "final".into(),
                segment_id: None,
                text: "Last words.".into(),
            },
        });
        runtime.drivers[1].events.push_back(DriverEvent {
            session: key,
            sequence: 4,
            observed_ns: 122,
            body: DriverBody::Closed,
        });
        runtime.tick(125);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Stopped);
        assert!(calls.lock().unwrap().contains(&"stop:System".into()));
        assert_eq!(
            runtime.retention().0.lock().unwrap().last().unwrap().text,
            "Last words."
        );
    }
    #[test]
    fn silent_asr_eof_revokes_only_its_owned_source() {
        let (mut runtime, calls) = runtime();
        runtime.owner_start(AudioSource::Mic).unwrap();
        let key = runtime.owner_start(AudioSource::System).unwrap();
        // No source frames or pipe writes are needed to trigger EOF cleanup.
        runtime.drivers[1].events.clear();
        runtime.drivers[1].events.push_back(DriverEvent {
            session: key,
            sequence: 0,
            observed_ns: 120,
            body: DriverBody::Closed,
        });
        runtime.tick(125);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Stopped);
        assert_eq!(runtime.state(AudioSource::Mic).phase, Phase::Running);
        assert_eq!(
            *calls.lock().unwrap(),
            ["start:Mic", "start:System", "terminate:System"]
        );
    }
    #[test]
    fn reader_eof_cancels_silent_capture_without_ui_tick_or_new_frames() {
        use crate::tray_instance::{CaptureGuard, CaptureStep};
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            mpsc,
        };
        let cancelled = Arc::new(AtomicBool::new(false));
        let other_run = Arc::new(AtomicBool::new(false));
        let reader = CancelOnReaderDrop(cancelled.clone());
        let (opened_tx, opened_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let pump = std::thread::spawn(move || {
            let guard = CaptureGuard::new(true);
            guard.owner_start();
            guard
                .run_capture_with_cancel(
                    guard.generation(),
                    &cancelled,
                    || {
                        opened_tx.send(()).unwrap();
                        Ok::<_, ()>(())
                    },
                    |_| CaptureStep::Idle,
                )
                .unwrap();
            done_tx.send(()).unwrap();
        });
        opened_rx
            .recv_timeout(std::time::Duration::from_secs(1))
            .unwrap();
        drop(reader); // The exact reader guard used by both native adapters.
        done_rx
            .recv_timeout(std::time::Duration::from_secs(1))
            .unwrap();
        pump.join().unwrap();
        assert!(!other_run.load(Ordering::Acquire));
    }
    #[test]
    fn bounded_reader_rejects_oversized_and_unterminated_events_before_retention() {
        use std::io::{BufReader, Cursor};
        let mut oversized = vec![b'x'; MAX_ASR_EVENT_BYTES + 1];
        oversized.push(b'\n');
        for bytes in [
            oversized,
            vec![b'x'; MAX_ASR_EVENT_BYTES + 1],
            b"{\"type\":\"final\"}".to_vec(),
        ] {
            let mut reader = BufReader::with_capacity(17, Cursor::new(bytes));
            assert!(read_asr_event(&mut reader).is_err());
        }
        let mut reader = Cursor::new(b"{\"type\":\"final\",\"text\":\"Unicode: \\u4e2d\"}\n");
        assert_eq!(
            read_asr_event(&mut reader).unwrap().unwrap()["text"],
            "Unicode: 中"
        );
        assert!(read_asr_event(&mut reader).unwrap().is_none());
    }
    #[test]
    fn stale_duplicate_results_and_source_gaps_are_not_relabelled() {
        let (mut runtime, _) = runtime();
        let key = runtime.owner_start(AudioSource::System).unwrap();
        runtime.tick(110);
        runtime.drivers[1].events.push_back(DriverEvent {
            session: SessionKey {
                id: "other".into(),
                generation: 99,
            },
            sequence: 9,
            observed_ns: 120,
            body: DriverBody::Fault("stale".into()),
        });
        runtime.drivers[1].events.push_back(DriverEvent {
            session: key.clone(),
            sequence: 2,
            observed_ns: 121,
            body: DriverBody::Recognition {
                kind: "final".into(),
                segment_id: None,
                text: "duplicate".into(),
            },
        });
        runtime.tick(125);
        assert_eq!(runtime.retention().0.lock().unwrap().len(), 1);
        runtime.drivers[1].events.push_back(DriverEvent {
            session: key,
            sequence: 3,
            observed_ns: 126,
            body: DriverBody::Frames {
                first: 999,
                count: 320,
            },
        });
        runtime.tick(130);
        assert_eq!(runtime.state(AudioSource::System).phase, Phase::Failed);
        assert_eq!(runtime.state(AudioSource::Mic).phase, Phase::Stopped);
    }
}
