//! Single-process Apple Metal trial. Link with the pinned voxtral.c objects in build.sh.
use std::{
    ffi::{c_char, c_void, CStr, CString},
    fs,
    path::Path,
    ptr,
    thread::sleep,
    time::{Duration, Instant},
};

const HZ: usize = 16_000;
const FRAME: usize = HZ / 50;
const INTERVAL_SECONDS: f32 = 0.2;

unsafe extern "C" {
    fn vox_metal_init() -> i32;
    fn vox_metal_available() -> i32;
    fn vox_metal_memory_used() -> usize;
    fn vox_metal_shutdown();
    fn vox_load(dir: *const c_char) -> *mut c_void;
    fn vox_free(model: *mut c_void);
    fn vox_stream_init(model: *mut c_void) -> *mut c_void;
    fn vox_set_processing_interval(stream: *mut c_void, seconds: f32);
    fn vox_stream_set_continuous(stream: *mut c_void, enable: i32);
    fn vox_stream_feed(stream: *mut c_void, audio: *const f32, count: i32) -> i32;
    fn vox_stream_get(stream: *mut c_void, tokens: *mut *const c_char, max: i32) -> i32;
    fn vox_stream_finish(stream: *mut c_void) -> i32;
    fn vox_stream_free(stream: *mut c_void);
    fn alarm(seconds: u32) -> u32;
    fn sysctlbyname(
        name: *const c_char,
        value: *mut c_void,
        len: *mut usize,
        new_value: *mut c_void,
        new_len: usize,
    ) -> i32;
}

fn check_pressure() {
    // Darwin NORMAL is 1. Stop the trial when macOS reports a warning or critical pressure.
    let mut level = 0i32;
    let mut len = size_of_val(&level);
    let status = unsafe {
        sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            ptr::addr_of_mut!(level).cast(),
            &mut len,
            ptr::null_mut(),
            0,
        )
    };
    if status != 0 || level != 1 {
        eprintln!("Stopped Voxtral trial. macOS pressure level {level}, sysctl status {status}.");
        std::process::exit(75);
    }
}

// Tokens may split a multibyte character. Count only changes to complete,
// nonempty display text, once per feed. Flush output never counts as a draft.
#[derive(Default)]
struct Transcript {
    bytes: Vec<u8>,
    displayed: usize,
    changed_us: Vec<u128>,
}

impl Transcript {
    fn drain(&mut self, stream: *mut c_void) {
        let mut tokens = [ptr::null(); 64];
        loop {
            // The API returns borrowed NUL-terminated tokens owned by this live stream.
            let n = unsafe { vox_stream_get(stream, tokens.as_mut_ptr(), tokens.len() as i32) };
            if n == 0 {
                return;
            }
            for token in &tokens[..n as usize] {
                assert!(!token.is_null());
                self.bytes
                    .extend(unsafe { CStr::from_ptr(*token) }.to_bytes());
            }
        }
    }

    fn mark(&mut self, at_us: u128) {
        let text = std::str::from_utf8(&self.bytes).unwrap_or_else(|err| {
            assert!(err.error_len().is_none(), "invalid token bytes");
            std::str::from_utf8(&self.bytes[..err.valid_up_to()]).unwrap()
        });
        let len = text.trim().len();
        if len > self.displayed {
            self.changed_us.push(at_us);
            self.displayed = len;
        }
    }
}

fn measure(model: *mut c_void, file: &Path) {
    let bytes = fs::read(file).expect("read public PCM");
    assert!(!bytes.is_empty() && bytes.len() % 2 == 0 && bytes.len() <= HZ * 2 * 90);
    let pcm: Vec<f32> = bytes
        .chunks_exact(2)
        .map(|s| f32::from(i16::from_le_bytes([s[0], s[1]])) / 32768.)
        .collect();
    let before = Instant::now();
    // The model outlives the stream. Streams are initialized and freed serially.
    let stream = unsafe { vox_stream_init(model) };
    assert!(!stream.is_null(), "stream initialization failed");
    unsafe {
        vox_set_processing_interval(stream, INTERVAL_SECONDS);
        vox_stream_set_continuous(stream, 1);
    }
    let setup_us = before.elapsed().as_micros();
    let mut result = Transcript::default();
    let mut busy = Duration::ZERO;
    let start = Instant::now();
    for (i, frame) in pcm.chunks(FRAME).enumerate() {
        // Release only samples that would have arrived at this point in time.
        // If inference lags, do not move the clock, drop audio or resend a prefix.
        let end = i * FRAME + frame.len();
        let due = Duration::from_nanos(end as u64 * 62_500);
        if let Some(wait) = due.checked_sub(start.elapsed()) {
            sleep(wait);
        }
        let tick = Instant::now();
        assert_eq!(
            unsafe { vox_stream_feed(stream, frame.as_ptr(), frame.len() as i32) },
            0
        );
        result.drain(stream);
        result.mark(start.elapsed().as_micros());
        busy += tick.elapsed();
    }
    let tick = Instant::now();
    assert_eq!(unsafe { vox_stream_finish(stream) }, 0);
    result.drain(stream);
    busy += tick.elapsed();
    let final_us = start.elapsed().as_micros();
    unsafe { vox_stream_free(stream) };
    let changes = result
        .changed_us
        .iter()
        .map(u128::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let hex: String = result.bytes.iter().map(|b| format!("{b:02x}")).collect();
    println!(
        "clip\t{}\t{}\t{setup_us}\t{}\t{final_us}\t{changes}\t{hex}",
        file.file_stem().unwrap().to_str().unwrap(),
        pcm.len(),
        busy.as_micros()
    );
}

fn main() {
    check_pressure();
    // Include time inside blocking model-load and GPU calls, before any audio arrives.
    std::thread::spawn(|| loop {
        sleep(Duration::from_millis(500));
        check_pressure();
    });
    let mut args = std::env::args().skip(1);
    let dir = CString::new(args.next().expect("model directory")).unwrap();
    let files = args.collect::<Vec<_>>();
    assert!(!files.is_empty(), "expected public .s16le files");
    // The runtime expects one global device and one model. No CPU fallback.
    let start = Instant::now();
    unsafe {
        alarm(300);
        assert_eq!(vox_metal_init(), 1, "Metal initialization failed");
        let model = vox_load(dir.as_ptr());
        assert!(
            !model.is_null() && vox_metal_available() != 0,
            "Metal load failed"
        );
        println!(
            "metal\t{}\t{}",
            start.elapsed().as_micros(),
            vox_metal_memory_used()
        );
        for file in files {
            alarm(180);
            measure(model, Path::new(&file));
        }
        vox_free(model);
        vox_metal_shutdown();
        alarm(0);
    }
}

#[test]
fn draft_changes_only_after_a_complete_visible_character() {
    let mut result = Transcript::default();
    for (i, b) in " 你好 ".as_bytes().iter().enumerate() {
        result.bytes.push(*b);
        result.mark(i as u128);
    }
    result.mark(99);
    assert_eq!(result.changed_us, [3, 6]);
}
