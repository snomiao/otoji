//! Instance boundaries and an opt-in, owner-triggered tray test policy.
//! These decisions are pure so process/capture failures can be tested offline.
use std::path::{Component, Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Condvar, Mutex,
};

#[derive(Clone, Debug, Default)]
pub struct LaunchOptions {
    pub test_mode: bool,
    pub data_dir: Option<PathBuf>,
    pub socket: Option<PathBuf>,
}

impl LaunchOptions {
    pub fn parse(args: &[String], default_dir: &Path) -> Result<Self, String> {
        let mut out = Self::default();
        let mut i = 0;
        while i < args.len() {
            match args[i].as_str() {
                "--test-mode" => out.test_mode = true,
                "--data-dir" | "--socket" => {
                    let flag = &args[i];
                    i += 1;
                    let value = args
                        .get(i)
                        .filter(|s| !s.starts_with('-'))
                        .ok_or_else(|| format!("{flag} requires an absolute path"))?;
                    let path = PathBuf::from(value);
                    if !path.is_absolute()
                        || path.components().any(|c| matches!(c, Component::ParentDir))
                    {
                        return Err(format!("{flag} requires an absolute path without .."));
                    }
                    let slot = if flag == "--data-dir" {
                        &mut out.data_dir
                    } else {
                        &mut out.socket
                    };
                    if slot.replace(path).is_some() {
                        return Err(format!("duplicate {flag}"));
                    }
                }
                "--send" => {
                    i += 1;
                    if args.get(i).is_none() {
                        return Err("--send requires a command".into());
                    }
                }
                "--no-listen" | "--dump-menu" => {}
                other if other.starts_with("-psn_") => {}
                other => return Err(format!("unknown tray argument: {other}")),
            }
            i += 1;
        }
        if out.test_mode {
            let dir = out
                .data_dir
                .as_ref()
                .ok_or("--test-mode requires --data-dir")?;
            let socket = out.socket.as_ref().ok_or("--test-mode requires --socket")?;
            if dir.starts_with(default_dir) || default_dir.starts_with(dir) {
                return Err("test data must be separate from the production data directory".into());
            }
            if socket.parent() != Some(dir.as_path()) {
                return Err(
                    "test socket must be directly inside the explicit test data directory".into(),
                );
            }
        } else if out.data_dir.is_some() {
            return Err("--data-dir requires --test-mode".into());
        }
        Ok(out)
    }

    /// Reject a production bundle identity before any AppKit initialization.
    pub fn validate_executable(&self, executable: &Path) -> Result<(), String> {
        if self.test_mode
            && executable
                .ancestors()
                .any(|p| p.extension().is_some_and(|e| e == "app"))
        {
            return Err("test mode requires the unbundled executable; do not launch an installed app bundle".into());
        }
        Ok(())
    }
}

struct CaptureState {
    armed: bool,
    generation: u64,
}

pub enum CaptureStep {
    Frame,
    Idle,
    Done,
}

pub struct CaptureGuard {
    test_mode: bool,
    state: Mutex<CaptureState>,
    changed: Condvar,
}
impl CaptureGuard {
    pub const fn new(test_mode: bool) -> Self {
        Self {
            test_mode,
            state: Mutex::new(CaptureState {
                armed: false,
                generation: 0,
            }),
            changed: Condvar::new(),
        }
    }
    pub fn owner_start(&self) {
        let mut state = self.state.lock().unwrap();
        if !state.armed {
            state.generation += 1;
            state.armed = true;
        }
        self.changed.notify_all();
    }
    /// Serializes with device open; once this returns, no old task may open.
    pub fn owner_stop(&self) {
        let mut state = self.state.lock().unwrap();
        state.armed = false;
        state.generation += 1;
        self.changed.notify_all();
    }
    pub fn permits_capture(&self) -> bool {
        !self.test_mode || self.state.lock().unwrap().armed
    }
    pub fn generation(&self) -> u64 {
        self.state.lock().unwrap().generation
    }
    fn matches(&self, state: &CaptureState, generation: u64) -> bool {
        !self.test_mode || (state.armed && state.generation == generation)
    }
    pub fn permits_generation(&self, generation: u64) -> bool {
        self.matches(&self.state.lock().unwrap(), generation)
    }
    pub fn permits_llm(&self) -> bool {
        !self.test_mode
    }
    /// In test mode the logical capture state, not a saved mic row, toggles.
    pub fn toggle_target(&self, pipeline_wants_listen: bool) -> bool {
        if self.test_mode {
            !self.permits_capture()
        } else {
            !pipeline_wants_listen
        }
    }
    /// Own the device on its capture thread. Open and revocation serialize on
    /// the same lock. `step` must not block in test mode. Idle waits wake on
    /// revocation and are capped at 10 ms even when no audio callback arrives.
    pub fn run_capture<S, E>(
        &self,
        generation: u64,
        open: impl FnOnce() -> Result<S, E>,
        step: impl FnMut(&mut S) -> CaptureStep,
    ) -> Result<bool, E> {
        self.run_capture_with_cancel(generation, &AtomicBool::new(false), open, step)
    }
    /// The per-run cancellation token also applies to production continuous
    /// mode. It never re-arms an old device task when a new source starts.
    pub fn run_capture_with_cancel<S, E>(
        &self,
        generation: u64,
        cancelled: &AtomicBool,
        open: impl FnOnce() -> Result<S, E>,
        mut step: impl FnMut(&mut S) -> CaptureStep,
    ) -> Result<bool, E> {
        let mut stream = {
            let state = self.state.lock().unwrap();
            if cancelled.load(Ordering::Acquire) || !self.matches(&state, generation) {
                return Ok(false);
            }
            open()?
        };
        while !cancelled.load(Ordering::Acquire) && self.permits_generation(generation) {
            match step(&mut stream) {
                CaptureStep::Done => break,
                CaptureStep::Frame => {}
                CaptureStep::Idle => {
                    let state = self.state.lock().unwrap();
                    if cancelled.load(Ordering::Acquire) || !self.matches(&state, generation) {
                        break;
                    }
                    let _ = self
                        .changed
                        .wait_timeout(state, std::time::Duration::from_millis(10))
                        .unwrap();
                }
            }
        }
        // Drop on this thread: macOS capture streams are not Send.
        drop(stream);
        Ok(true)
    }
}

/// Only a retained, unreaped child handle can be stopped. No discovery/fallback.
pub trait OwnedProcess {
    fn alive(&mut self) -> bool;
    fn stop(&mut self);
}
impl OwnedProcess for std::process::Child {
    fn alive(&mut self) -> bool {
        matches!(self.try_wait(), Ok(None))
    }
    fn stop(&mut self) {
        let _ = self.kill();
        let _ = self.wait();
    }
}
pub fn stop_owned<P: OwnedProcess>(child: &mut Option<P>) -> bool {
    let Some(mut owned) = child.take() else {
        return false;
    };
    if !owned.alive() {
        return false;
    }
    owned.stop();
    true
}

/// The OS-reported peer must be the current tray-owned child, not just a socket
/// at the right path. A stale/missing/mismatched peer never invokes delivery.
pub fn deliver_to_peer(
    owned_pid: Option<u32>,
    peer_pid: u32,
    deliver: impl FnOnce() -> std::io::Result<()>,
) -> std::io::Result<()> {
    if owned_pid != Some(peer_pid) || peer_pid == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "control peer is not the owned listen child",
        ));
    }
    deliver()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(s: &[&str]) -> Vec<String> {
        s.iter().map(|s| (*s).into()).collect()
    }
    #[test]
    fn test_endpoints_are_explicit_and_nondefault() {
        let default = Path::new("/production/otoji");
        for a in [
            args(&["--test-mode"]),
            args(&["--test-mode", "--data-dir", "/scratch/test"]),
            args(&[
                "--test-mode",
                "--data-dir",
                "/production/otoji",
                "--socket",
                "/production/otoji/test.sock",
            ]),
            args(&[
                "--test-mode",
                "--data-dir",
                "/scratch/test",
                "--socket",
                "/production/otoji/tray-ctl.sock",
            ]),
            args(&[
                "--test-mode",
                "--data-dir",
                "relative",
                "--socket",
                "/scratch/test/test.sock",
            ]),
        ] {
            assert!(LaunchOptions::parse(&a, default).is_err());
        }
        let opts = LaunchOptions::parse(
            &args(&[
                "--test-mode",
                "--data-dir",
                "/scratch/test",
                "--socket",
                "/scratch/test/test.sock",
            ]),
            default,
        )
        .unwrap();
        assert!(opts
            .validate_executable(Path::new(
                "/Applications/otoji.app/Contents/MacOS/otoji-tray"
            ))
            .is_err());
        assert!(opts
            .validate_executable(Path::new("/scratch/bin/otoji-tray"))
            .is_ok());
    }
    #[test]
    fn reload_permission_and_restart_cannot_arm_test_capture() {
        let gate = CaptureGuard::new(true);
        for _event in [
            "startup",
            "permission granted",
            "enabled mic edit",
            "supervise",
            "wake",
        ] {
            assert!(!gate.permits_capture());
        }
        gate.owner_start();
        assert!(gate.permits_capture());
        assert!(!gate.permits_llm());
        gate.owner_stop();
        for _ in 0..3 {
            assert!(!gate.permits_capture());
        }
    }
    #[test]
    fn a_new_trigger_does_not_reauthorize_an_old_capture_task() {
        let gate = CaptureGuard::new(true);
        gate.owner_start();
        let old = gate.generation();
        assert!(gate.permits_generation(old));
        gate.owner_stop();
        gate.owner_start();
        assert!(!gate.permits_generation(old));
        assert!(gate.permits_generation(gate.generation()));
    }

    #[test]
    fn delayed_device_open_is_refused_after_release() {
        let gate = CaptureGuard::new(true);
        gate.owner_start();
        let generation = gate.generation();
        gate.owner_stop();
        let ran = gate
            .run_capture::<(), ()>(
                generation,
                || panic!("revoked task must not open a device"),
                |_| panic!("revoked task must not consume frames"),
            )
            .unwrap();
        assert!(!ran);
    }

    #[test]
    fn no_frame_capture_drops_without_waiting_for_an_audio_callback() {
        use std::sync::{mpsc, Arc};
        use std::time::Duration;
        let gate = Arc::new(CaptureGuard::new(true));
        gate.owner_start();
        let generation = gate.generation();
        let (opened_tx, opened_rx) = mpsc::channel();
        let (dropped_tx, dropped_rx) = mpsc::channel();
        struct Device {
            dropped: mpsc::Sender<()>,
            _thread_local: std::rc::Rc<()>,
        }
        impl Drop for Device {
            fn drop(&mut self) {
                self.dropped.send(()).unwrap();
            }
        }
        let worker_gate = gate.clone();
        let worker = std::thread::spawn(move || {
            worker_gate
                .run_capture(
                    generation,
                    || {
                        opened_tx.send(()).unwrap();
                        Ok::<_, ()>(Device {
                            dropped: dropped_tx,
                            _thread_local: std::rc::Rc::new(()),
                        })
                    },
                    |_| CaptureStep::Idle,
                )
                .unwrap()
        });
        opened_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        gate.owner_stop();
        dropped_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("zero-frame device retained after release");
        assert!(worker.join().unwrap());
    }

    #[test]
    fn revocation_serializes_with_an_inflight_open() {
        use std::sync::{mpsc, Arc};
        use std::time::Duration;
        let gate = Arc::new(CaptureGuard::new(true));
        gate.owner_start();
        let generation = gate.generation();
        let (opening_tx, opening_rx) = mpsc::channel();
        let (finish_tx, finish_rx) = mpsc::channel();
        let (stopping_tx, stopping_rx) = mpsc::channel();
        let (stopped_tx, stopped_rx) = mpsc::channel();
        let opening_gate = gate.clone();
        let worker = std::thread::spawn(move || {
            opening_gate
                .run_capture(
                    generation,
                    || {
                        opening_tx.send(()).unwrap();
                        finish_rx.recv_timeout(Duration::from_secs(1)).unwrap();
                        Ok::<_, ()>(())
                    },
                    |_| CaptureStep::Idle,
                )
                .unwrap()
        });
        opening_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        let stopping_gate = gate.clone();
        let stopper = std::thread::spawn(move || {
            stopping_tx.send(()).unwrap();
            stopping_gate.owner_stop();
            stopped_tx.send(()).unwrap();
        });
        stopping_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(stopped_rx.try_recv().is_err()); // open holds the lifecycle lock
        finish_tx.send(()).unwrap();
        stopped_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        stopper.join().unwrap();
        worker.join().unwrap();
        assert!(!gate
            .run_capture::<(), ()>(generation, || panic!("late open"), |_| CaptureStep::Done)
            .unwrap());
    }

    #[test]
    fn first_toggle_after_ptt_release_starts_capture_even_if_mic_row_is_enabled() {
        let gate = CaptureGuard::new(true);
        gate.owner_start(); // PTT start
        gate.owner_stop(); // PTT end, saved mic row remains enabled
        assert!(gate.toggle_target(true));
        gate.owner_start(); // actual Toggle dispatcher arms this target
        assert!(!gate.toggle_target(true));
    }

    #[test]
    fn production_stop_cancels_a_zero_frame_run_without_disabling_continuous_policy() {
        use std::sync::{mpsc, Arc};
        use std::time::Duration;
        let guard = Arc::new(CaptureGuard::new(false));
        let cancelled = Arc::new(AtomicBool::new(false));
        let (opened_tx, opened_rx) = mpsc::channel();
        let (dropped_tx, dropped_rx) = mpsc::channel();
        struct Device(mpsc::Sender<()>);
        impl Drop for Device {
            fn drop(&mut self) {
                self.0.send(()).unwrap();
            }
        }
        let worker_guard = guard.clone();
        let worker_cancel = cancelled.clone();
        let worker = std::thread::spawn(move || {
            worker_guard
                .run_capture_with_cancel(
                    0,
                    &worker_cancel,
                    || {
                        opened_tx.send(()).unwrap();
                        Ok::<_, ()>(Device(dropped_tx))
                    },
                    |_| CaptureStep::Idle,
                )
                .unwrap()
        });
        opened_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        cancelled.store(true, Ordering::Release);
        guard.owner_stop();
        dropped_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        worker.join().unwrap();
        assert!(guard.permits_capture()); // normal production continuous default survives
        assert!(!guard
            .run_capture_with_cancel::<(), ()>(
                0,
                &cancelled,
                || panic!("old run re-opened"),
                |_| CaptureStep::Done
            )
            .unwrap());
    }

    #[test]
    fn production_continuous_mode_is_preserved() {
        let gate = CaptureGuard::new(false);
        assert!(gate.permits_capture());
        assert!(gate.permits_llm());
        gate.owner_stop();
        assert!(gate.permits_capture());
        assert!(
            !LaunchOptions::parse(&[], Path::new("/production/otoji"))
                .unwrap()
                .test_mode
        );
    }
    #[derive(Default)]
    struct MockProcess {
        alive: bool,
        stops: usize,
    }
    impl OwnedProcess for MockProcess {
        fn alive(&mut self) -> bool {
            self.alive
        }
        fn stop(&mut self) {
            self.stops += 1;
        }
    }
    #[test]
    fn stopping_without_owned_child_never_touches_other_processes() {
        let unrelated = MockProcess {
            alive: true,
            stops: 0,
        };
        let mut absent: Option<MockProcess> = None;
        assert!(!stop_owned(&mut absent));
        assert_eq!(unrelated.stops, 0);
        let mut exited = Some(MockProcess::default());
        assert!(!stop_owned(&mut exited));
    }
    #[test]
    fn stop_targets_only_the_retained_live_child() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        struct Process {
            count: Arc<AtomicUsize>,
        }
        impl OwnedProcess for Process {
            fn alive(&mut self) -> bool {
                true
            }
            fn stop(&mut self) {
                self.count.fetch_add(1, Ordering::SeqCst);
            }
        }
        let owned = Arc::new(AtomicUsize::new(0));
        let unrelated = Arc::new(AtomicUsize::new(0));
        let _other = Process {
            count: unrelated.clone(),
        };
        let mut child = Some(Process {
            count: owned.clone(),
        });
        assert!(stop_owned(&mut child));
        assert_eq!(owned.load(Ordering::SeqCst), 1);
        assert_eq!(unrelated.load(Ordering::SeqCst), 0);
        assert!(!stop_owned(&mut child));
        assert_eq!(owned.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn only_verified_peer_receives_control() {
        let mut sent = Vec::new();
        for (owner, peer) in [(None, 42), (Some(42), 51), (Some(0), 0)] {
            assert!(deliver_to_peer(owner, peer, || {
                sent.push("wrong");
                Ok(())
            })
            .is_err());
        }
        assert!(sent.is_empty());
        deliver_to_peer(Some(42), 42, || {
            sent.push("PTT_START");
            Ok(())
        })
        .unwrap();
        assert_eq!(sent, ["PTT_START"]);
        assert!(
            deliver_to_peer(Some(42), 42, || Err(std::io::ErrorKind::BrokenPipe.into())).is_err()
        );
    }
}
