//! Framed ScreenCaptureKit transport. Decoder tests use generated PCM only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub host_ns: u64,
    pub samples: Vec<i16>,
}
#[derive(Default)]
pub struct Decoder {
    pending: Vec<u8>,
    last_ns: Option<u64>,
}
impl Decoder {
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Frame>, String> {
        if self.pending.len().saturating_add(bytes.len()) > 65_536 {
            return Err("System audio transport buffer overflow".into());
        }
        self.pending.extend_from_slice(bytes);
        let mut frames = Vec::new();
        while self.pending.len() >= 16 {
            if &self.pending[..4] != b"OSA1" {
                return Err("Invalid system audio packet".into());
            }
            let host_ns = u64::from_le_bytes(self.pending[4..12].try_into().unwrap());
            let count = u32::from_le_bytes(self.pending[12..16].try_into().unwrap()) as usize;
            if count == 0 || count > 16_000 {
                return Err("Unbounded system audio packet".into());
            }
            let size = 16 + count * 2;
            if self.pending.len() < size {
                break;
            }
            if self.last_ns.is_some_and(|last| host_ns < last) {
                return Err("System audio timestamp moved backwards".into());
            }
            let samples = self.pending[16..size]
                .chunks_exact(2)
                .map(|b| i16::from_le_bytes([b[0], b[1]]))
                .collect();
            frames.push(Frame { host_ns, samples });
            self.last_ns = Some(host_ns);
            self.pending.drain(..size);
        }
        Ok(frames)
    }
    pub fn finish(&self) -> Result<(), String> {
        if self.pending.is_empty() {
            Ok(())
        } else {
            Err("System audio stream ended mid-packet".into())
        }
    }
}

#[cfg(target_os = "macos")]
pub fn host_time_ns() -> u64 {
    static TIMEBASE: std::sync::OnceLock<(u32, u32)> = std::sync::OnceLock::new();
    #[repr(C)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }
    extern "C" {
        fn mach_timebase_info(value: *mut Timebase) -> i32;
        fn mach_absolute_time() -> u64;
    }
    let &(numer, denom) = TIMEBASE.get_or_init(|| {
        let mut value = Timebase { numer: 0, denom: 0 };
        unsafe {
            mach_timebase_info(&mut value);
        }
        (value.numer, value.denom.max(1))
    });
    ((unsafe { mach_absolute_time() } as u128 * u128::from(numer)) / u128::from(denom))
        .min(u64::MAX as u128) as u64
}

#[cfg(target_os = "macos")]
pub mod native {
    use super::{Decoder, Frame};
    use std::{
        io::{ErrorKind, Read},
        os::fd::AsRawFd,
        path::Path,
        process::{Child, ChildStdout, Command, Stdio},
        sync::atomic::{AtomicBool, Ordering},
        time::{Duration, Instant},
    };
    pub struct Capture {
        child: Child,
        stdout: ChildStdout,
        decoder: Decoder,
    }
    impl Capture {
        /// Called inside the source guard's serialized open operation. READY
        /// means native capture started, not that ASR recognized any speech.
        pub fn open(helper: &Path, cancelled: &AtomicBool) -> Result<Self, String> {
            if !helper.is_absolute() || !helper.is_file() {
                return Err(
                    "System audio helper is missing; compile the sibling helper first".into(),
                );
            }
            let mut child = Command::new(helper)
                .args(["--parent-pid", &std::process::id().to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .map_err(|_| "System audio helper could not start")?;
            let Some(stdout) = child.stdout.take() else {
                let _ = child.kill();
                let _ = child.wait();
                return Err("System helper has no output".into());
            };
            let mut capture = Self {
                child,
                stdout,
                decoder: Decoder::default(),
            };
            let fd = capture.stdout.as_raw_fd();
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
            {
                return Err("Cannot bound system audio reads".into());
            }
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut ready = [0u8; 4];
            let mut read = 0;
            while read < ready.len() {
                if cancelled.load(Ordering::Acquire) {
                    return Err("System audio start cancelled".into());
                }
                if Instant::now() >= deadline {
                    return Err("System audio start timed out".into());
                }
                match capture.stdout.read(&mut ready[read..]) {
                    Ok(0) => {
                        return Err(
                            "System capture did not start; existing OS access is required".into(),
                        )
                    }
                    Ok(n) => read += n,
                    Err(e) if e.kind() == ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(e) if e.kind() == ErrorKind::Interrupted => {}
                    Err(_) => return Err("System audio readiness read failed".into()),
                }
            }
            if &ready != b"OSAR" {
                return Err("System audio helper protocol mismatch".into());
            }
            Ok(capture)
        }
        pub fn poll(&mut self) -> Result<Option<Vec<Frame>>, String> {
            let mut bytes = [0u8; 8192];
            match self.stdout.read(&mut bytes) {
                Ok(0) => {
                    self.decoder.finish()?;
                    Err("System audio helper closed".into())
                }
                Ok(n) => self.decoder.push(&bytes[..n]).map(Some),
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {
                    Ok(None)
                }
                Err(_) => Err("System audio read failed".into()),
            }
        }
    }
    impl Drop for Capture {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn packet(time: u64, samples: &[i16]) -> Vec<u8> {
        let mut out = b"OSA1".to_vec();
        out.extend(time.to_le_bytes());
        out.extend((samples.len() as u32).to_le_bytes());
        for s in samples {
            out.extend(s.to_le_bytes());
        }
        out
    }
    #[test]
    fn fragmented_packets_preserve_generated_pcm_and_host_timestamps() {
        let samples: Vec<i16> = (0..320).map(|n| (n * 31) as i16).collect();
        let bytes = packet(123_000_000, &samples);
        let mut decoder = Decoder::default();
        let mut output = Vec::new();
        for part in bytes.chunks(7) {
            output.extend(decoder.push(part).unwrap());
        }
        assert_eq!(
            output,
            [Frame {
                host_ns: 123_000_000,
                samples
            }]
        );
        assert!(decoder.finish().is_ok());
    }
    #[test]
    fn corruption_truncation_overflow_and_clock_regression_fail_closed() {
        let mut decoder = Decoder::default();
        assert!(decoder.push(&[0; 16]).is_err());
        let mut decoder = Decoder::default();
        decoder.push(&packet(10, &[1])[..17]).unwrap();
        assert!(decoder.finish().is_err());
        assert!(Decoder::default().push(&vec![0; 65_537]).is_err());
        let mut decoder = Decoder::default();
        decoder.push(&packet(10, &[1])).unwrap();
        assert!(decoder.push(&packet(9, &[2])).is_err());
        let mut bad = packet(10, &[1]);
        bad[12..16].copy_from_slice(&16_001u32.to_le_bytes());
        assert!(Decoder::default().push(&bad).is_err());
    }
}
