// Source-specific lifecycle adapter. Mic remains owned by overlay; system owns
// a separate helper, local ASR child, guard, reader and data directory.
use otoji::{
    core::AudioSource,
    dual_audio::{
        AsrPolicy, DriverBody, DriverEvent, DualTracks, Record, Retention, SessionKey, TrackDriver,
    },
    tray_instance::{CaptureGuard, CaptureStep},
};
use std::{
    cell::RefCell,
    collections::VecDeque,
    io::Write,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
};

fn slot(source: AudioSource) -> usize {
    if source == AudioSource::Mic {
        0
    } else {
        1
    }
}
fn now() -> u64 {
    otoji::system_audio::host_time_ns()
}
static SYSTEM_GUARD: CaptureGuard = CaptureGuard::new(true);
static SYSTEM_CANCELLED: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);
fn cancel_system_run() {
    if let Some(cancelled) = SYSTEM_CANCELLED.lock().unwrap().as_ref() {
        cancelled.store(true, Ordering::Release);
    }
}
static SYSTEM_CHILD: Mutex<Option<Child>> = Mutex::new(None);
struct Inbox {
    key: SessionKey,
    next: u64,
    events: VecDeque<DriverEvent>,
}
fn inboxes() -> &'static [Mutex<Option<Inbox>>; 2] {
    static BOXES: OnceLock<[Mutex<Option<Inbox>>; 2]> = OnceLock::new();
    BOXES.get_or_init(|| [Mutex::new(None), Mutex::new(None)])
}
#[derive(Clone)]
struct Journal(Option<Arc<Mutex<std::fs::File>>>);
impl Journal {
    fn open() -> Result<Self, String> {
        use std::os::unix::fs::OpenOptionsExt;
        if !otoji::config::load().source_journal {
            return Ok(Self(None));
        }
        let mut options = std::fs::OpenOptions::new();
        options
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW);
        options
            .open(otoji::notes::data_dir().join("source-transcripts.jsonl"))
            .map(|f| Self(Some(Arc::new(Mutex::new(f)))))
            .map_err(|_| "Source transcript journal unavailable".into())
    }
}
impl Retention for Journal {
    fn append(&mut self, record: &Record) -> Result<(), String> {
        let Some(file) = &self.0 else {
            return Ok(());
        };
        let mut line = serde_json::to_vec(record).map_err(|_| "Source record encoding failed")?;
        line.push(b'\n');
        file.lock()
            .unwrap()
            .write_all(&line)
            .map_err(|_| "Source record write failed".into())
    }
}
// Reader threads retain finals directly, including late finals from an older
// owned reader. The scheduler journals lifecycle failures without duplicating ASR.
struct LifecycleJournal(Journal);
impl Retention for LifecycleJournal {
    fn append(&mut self, record: &Record) -> Result<(), String> {
        if record.kind == "source_error" {
            notice(record.source, format!("Source stopped: {}", record.text));
            self.0.append(record)
        } else {
            Ok(())
        }
    }
}
#[derive(Clone)]
pub struct OwnedTrack {
    source: AudioSource,
    key: SessionKey,
    epoch: u64,
    frames: Arc<AtomicU64>,
    journal: Journal,
}
fn publish(track: &OwnedTrack, observed_ns: u64, body: DriverBody) {
    let mut inbox = inboxes()[slot(track.source)].lock().unwrap();
    let Some(inbox) = inbox.as_mut().filter(|b| b.key == track.key) else {
        return;
    };
    let body = if inbox.events.len() >= 512 {
        inbox.events.clear();
        DriverBody::Fault("Source event queue overflow".into())
    } else {
        body
    };
    let sequence = inbox.next;
    inbox.next += 1;
    inbox.events.push_back(DriverEvent {
        session: track.key.clone(),
        sequence,
        observed_ns: observed_ns.max(track.epoch),
        body,
    });
}
fn notice(source: AudioSource, text: String) {
    let mut notices = NOTICES.lock().unwrap();
    if notices.len() >= 32 {
        notices.pop_front();
    }
    notices.push_back((source, text));
}
static NOTICES: Mutex<VecDeque<(AudioSource, String)>> = Mutex::new(VecDeque::new());

struct Driver {
    source: AudioSource,
    epoch: u64,
    journal: Journal,
}
impl TrackDriver for Driver {
    fn source(&self) -> AudioSource {
        self.source
    }
    fn start(&mut self, key: &SessionKey, policy: AsrPolicy) -> Result<(), String> {
        if policy != AsrPolicy::LocalOnly {
            return Err("Only local recognition is supported".into());
        }
        *inboxes()[slot(self.source)].lock().unwrap() = Some(Inbox {
            key: key.clone(),
            next: 0,
            events: VecDeque::new(),
        });
        if self.source == AudioSource::System {
            start_system(OwnedTrack {
                source: self.source,
                key: key.clone(),
                epoch: self.epoch,
                frames: Arc::new(AtomicU64::new(0)),
                journal: self.journal.clone(),
            })?;
        }
        Ok(())
    }
    fn try_event(&mut self) -> Result<Option<DriverEvent>, String> {
        Ok(inboxes()[slot(self.source)]
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|b| b.events.pop_front()))
    }
    fn stop_input(&mut self) -> Result<(), String> {
        if self.source == AudioSource::System {
            cancel_system_run();
            SYSTEM_GUARD.owner_stop();
        } else {
            super::overlay::stop_listen();
        }
        Ok(())
    }
    fn terminate_owned(&mut self) {
        if self.source == AudioSource::System {
            cancel_system_run();
            SYSTEM_GUARD.owner_stop();
            otoji::tray_instance::stop_owned(&mut *SYSTEM_CHILD.lock().unwrap());
        } else {
            super::overlay::stop_listen();
        }
    }
    fn close_owned(&mut self) {
        if self.source == AudioSource::System {
            self.terminate_owned();
        } else {
            super::overlay::cancel_capture_after_eof();
        }
    }
}
struct Controller {
    runtime: DualTracks<Driver, LifecycleJournal>,
    journal: Journal,
    epoch: u64,
}
thread_local! { static CONTROLLER: RefCell<Option<Controller>> = const { RefCell::new(None) }; }
fn with_controller<T>(f: impl FnOnce(&mut Controller) -> Result<T, String>) -> Result<T, String> {
    CONTROLLER.with(|cell| {
        let mut value = cell.borrow_mut();
        if value.is_none() {
            let journal = Journal::open()?;
            let epoch = now();
            let runtime = DualTracks::new(
                Driver {
                    source: AudioSource::Mic,
                    epoch,
                    journal: journal.clone(),
                },
                Driver {
                    source: AudioSource::System,
                    epoch,
                    journal: journal.clone(),
                },
                LifecycleJournal(journal.clone()),
                epoch,
                uuid::Uuid::new_v4().simple().to_string(),
            )?;
            *value = Some(Controller {
                runtime,
                journal,
                epoch,
            });
        }
        f(value.as_mut().unwrap())
    })
}
pub fn mic_started() -> Option<OwnedTrack> {
    match with_controller(|controller| {
        let key = controller.runtime.adopt_owned_mic()?;
        Ok(OwnedTrack {
            source: AudioSource::Mic,
            key,
            epoch: controller.epoch,
            frames: Arc::new(AtomicU64::new(0)),
            journal: controller.journal.clone(),
        })
    }) {
        Ok(track) => Some(track),
        Err(e) => {
            notice(AudioSource::Mic, e);
            None
        }
    }
}
pub fn capture_ready(track: &OwnedTrack) {
    publish(track, now(), DriverBody::Ready);
}
pub fn frames(track: &OwnedTrack, count: usize, capture_ns: Option<u64>) {
    let first = track.frames.fetch_add(count as u64, Ordering::AcqRel);
    publish(
        track,
        capture_ns.unwrap_or_else(now),
        DriverBody::Frames {
            first,
            count: count as u32,
        },
    );
}
pub fn closed(track: &OwnedTrack) {
    publish(track, now(), DriverBody::Closed);
}
pub fn reader_failed(track: &OwnedTrack, error: String) {
    notice(track.source, error.clone());
    publish(track, now(), DriverBody::Fault(error));
}
pub fn recognition(track: &OwnedTrack, value: &serde_json::Value) {
    let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let text = value.get("text").and_then(|v| v.as_str()).unwrap_or("");
    if text.len() > otoji::dual_audio::MAX_ASR_EVENT_BYTES {
        reader_failed(track, "Source result exceeds size limit".into());
        return;
    }
    if matches!(
        kind,
        "final" | "ptt_final" | "ptt_upgrade" | "ptt_translated"
    ) {
        let record = Record {
            source: track.source,
            session: track.key.clone(),
            epoch_ns: track.epoch,
            observed_ns: now(),
            observed_input_frames: track.frames.load(Ordering::Acquire),
            sample_rate: 16_000,
            kind: kind.into(),
            segment_id: value
                .get("segment_id")
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            text: text.into(),
        };
        if track.journal.clone().append(&record).is_err() {
            notice(track.source, "Transcript retention failed".into());
            publish(
                track,
                now(),
                DriverBody::Fault("Transcript retention failed".into()),
            );
            return;
        }
    }
    if matches!(kind, "partial" | "final" | "ptt_partial" | "ptt_final") {
        // Caption channels are independent. System output never enters cursor.
        if track.source == AudioSource::System {
            super::overlay::system_caption(text, kind.ends_with("partial"));
        }
        publish(
            track,
            now(),
            DriverBody::Recognition {
                kind: kind.into(),
                segment_id: None,
                text: String::new(),
            },
        );
    }
    if kind == "error" {
        publish(
            track,
            now(),
            DriverBody::Fault("Source recognizer reported an error".into()),
        );
    }
}
pub fn set_system(on: bool) {
    let result = with_controller(|controller| {
        if on {
            controller.runtime.owner_start(AudioSource::System)?;
        } else {
            controller.runtime.owner_stop(AudioSource::System, now())?;
        }
        Ok(())
    });
    if let Err(e) = result {
        notice(AudioSource::System, e);
    }
}
pub fn shutdown() {
    cancel_system_run();
    SYSTEM_GUARD.owner_stop();
    otoji::tray_instance::stop_owned(&mut *SYSTEM_CHILD.lock().unwrap());
}
pub fn tick() -> bool {
    let _ = with_controller(|controller| {
        controller.runtime.tick(now());
        Ok(())
    });
    for (source, text) in std::mem::take(&mut *NOTICES.lock().unwrap()) {
        if source == AudioSource::System {
            super::overlay::system_caption(&text, false);
        } else {
            super::overlay::notify(&text);
        }
    }
    static LAST: Mutex<Option<String>> = Mutex::new(None);
    let phase = system_state();
    let mut last = LAST.lock().unwrap();
    if last.as_ref() == Some(&phase) {
        false
    } else {
        *last = Some(phase);
        true
    }
}
pub fn system_state() -> String {
    with_controller(|c| Ok(format!("{:?}", c.runtime.state(AudioSource::System).phase)))
        .unwrap_or_else(|_| "Unavailable".into())
}

fn start_system(track: OwnedTrack) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let directory = otoji::notes::data_dir().join(format!("sys-{}", track.key.id));
    std::fs::create_dir(&directory)
        .map_err(|_| "Cannot create a fresh system-source data directory")?;
    std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))
        .map_err(|_| "Cannot protect system-source data")?;
    let parent = std::env::current_exe()
        .map_err(|_| "Current executable unavailable")?
        .parent()
        .ok_or("No executable directory")?
        .to_owned();
    let executable = parent.join("otoji");
    let helper = parent.join("otoji-system-audio");
    if !executable.is_file() || !helper.is_file() {
        return Err("System source requires sibling otoji and otoji-system-audio binaries".into());
    }
    if !matches!(
        SYSTEM_CHILD.lock().unwrap().as_mut().map(|c| c.try_wait()),
        None | Some(Ok(Some(_)))
    ) {
        return Err("Previous system recognizer is still active".into());
    }
    let mut child = Command::new(executable)
        .args(["listen", "-", "--plain", "--provider", "sensevoice"])
        .env("OTOJI_DATA_DIR", &directory)
        .env("OTOJI_TRAY_TEST_MODE", "1")
        .env("OTOJI_STT_ONLY", "1")
        .env("OTOJI_TRANSCRIPT_SOURCE", "sys")
        .env("OTOJI_NUM_THREADS", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|_| "System recognizer could not start")?;
    let Some(stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("System recognizer input unavailable".into());
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("System recognizer output unavailable".into());
    };
    *SYSTEM_CHILD.lock().unwrap() = Some(child);
    let cancelled = Arc::new(AtomicBool::new(false));
    if let Some(old) = SYSTEM_CANCELLED.lock().unwrap().replace(cancelled.clone()) {
        old.store(true, Ordering::Release);
    }
    let reader_cancelled = cancelled.clone();
    SYSTEM_GUARD.owner_start();
    let generation = SYSTEM_GUARD.generation();
    let reader = track.clone();
    std::thread::Builder::new()
        .name("system-asr-events".into())
        .spawn(move || {
            let _revoke = otoji::dual_audio::CancelOnReaderDrop(reader_cancelled);
            let mut events = std::io::BufReader::new(stdout);
            loop {
                match otoji::dual_audio::read_asr_event(&mut events) {
                    Ok(Some(value)) => recognition(&reader, &value),
                    Ok(None) => break,
                    Err(error) => {
                        reader_failed(&reader, error);
                        break;
                    }
                }
            }
            closed(&reader);
        })
        .map_err(|_| "System event reader could not start")?;
    std::thread::Builder::new()
        .name("system-audio-pump".into())
        .spawn(move || pump_system(track, helper, stdin, generation, cancelled))
        .map_err(|_| "System capture thread could not start")?;
    Ok(())
}
fn pump_system(
    track: OwnedTrack,
    helper: PathBuf,
    mut stdin: std::process::ChildStdin,
    generation: u64,
    cancelled: Arc<AtomicBool>,
) {
    use std::os::fd::AsRawFd;
    let fd = stdin.as_raw_fd();
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        publish(
            &track,
            now(),
            DriverBody::Fault("System input pipe cannot be bounded".into()),
        );
        return;
    }
    if stdin
        .write_all(&super::overlay::streaming_wav_header())
        .is_err()
    {
        publish(
            &track,
            now(),
            DriverBody::Fault("System ASR input closed".into()),
        );
        return;
    }
    let mut failure = None;
    let result = SYSTEM_GUARD.run_capture_with_cancel(
        generation,
        &cancelled,
        || {
            let capture = otoji::system_audio::native::Capture::open(&helper, &cancelled)?;
            capture_ready(&track);
            Ok::<_, String>(capture)
        },
        |capture| match capture.poll() {
            Ok(None) => CaptureStep::Idle,
            Ok(Some(packets)) => {
                for packet in packets {
                    let bytes: Vec<u8> = packet
                        .samples
                        .iter()
                        .flat_map(|s| s.to_le_bytes())
                        .collect();
                    if stdin.write_all(&bytes).is_err() {
                        failure = Some("System ASR input backpressure/closure".to_owned());
                        return CaptureStep::Done;
                    }
                    frames(&track, packet.samples.len(), Some(packet.host_ns));
                }
                CaptureStep::Frame
            }
            Err(e) => {
                failure = Some(e);
                CaptureStep::Done
            }
        },
    );
    if let Err(e) = result {
        failure = Some(e);
    }
    if let Some(error) = failure {
        publish(&track, now(), DriverBody::Fault(error));
    }
    // stdin drops here so this source's local ASR can drain. Mic is untouched.
}
