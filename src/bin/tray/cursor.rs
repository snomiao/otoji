// PID-directed, observed, at-most-once native insertion attempts. No clipboard,
// global keyboard posting, focus activation or full-value AX writes exist here.
use std::{cell::RefCell, collections::VecDeque, ffi::{c_void, CString}, rc::Rc, sync::Mutex, time::{Duration, Instant}};
use otoji::{core::AudioSource, dictation::{BatchOutcome, BatchTarget, CommitEvidence, Dictation, FocusedTarget, Outcome, TextState, UnicodeAttempt}};

#[repr(C)] #[derive(Clone, Copy)] struct Range { location: isize, length: isize }
extern "C" {
    fn AXUIElementCreateSystemWide() -> *const c_void;
    fn AXUIElementCopyAttributeValue(element: *const c_void, attribute: *const c_void, value: *mut *const c_void) -> i32;
    fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;
    fn AXUIElementSetMessagingTimeout(element: *const c_void, seconds: f32) -> i32;
    fn AXValueGetTypeID() -> usize;
    fn AXValueGetValue(value: *const c_void, kind: u32, output: *mut c_void) -> u8;
    fn CFStringCreateWithCString(allocator: *const c_void, text: *const i8, encoding: u32) -> *const c_void;
    fn CFStringGetTypeID() -> usize;
    fn CFStringGetLength(value: *const c_void) -> isize;
    fn CFStringGetCharacters(value: *const c_void, range: Range, output: *mut u16);
    fn CFGetTypeID(value: *const c_void) -> usize;
    fn CFEqual(a: *const c_void, b: *const c_void) -> u8;
    fn CFRetain(value: *const c_void) -> *const c_void;
    fn CFRelease(value: *const c_void);
    fn CGEventCreateKeyboardEvent(source: *const c_void, key: u16, down: bool) -> *const c_void;
    fn CGEventKeyboardSetUnicodeString(event: *const c_void, length: usize, text: *const u16);
    fn CGEventSetFlags(event: *const c_void, flags: u64);
    fn CGEventPostToPid(pid: i32, event: *const c_void);
}
struct Ref(*const c_void, std::marker::PhantomData<Rc<()>>);
impl Ref { fn owned(p: *const c_void) -> Result<Self, String> { if p.is_null() { Err("Native target unavailable".into()) } else { Ok(Self(p, Default::default())) } } }
impl Clone for Ref { fn clone(&self) -> Self { unsafe { CFRetain(self.0); } Self(self.0, Default::default()) } }
impl Drop for Ref { fn drop(&mut self) { unsafe { CFRelease(self.0); } } }
fn attribute(element: &Ref, name: &str) -> Result<Ref, String> {
    let name = CString::new(name).map_err(|_| "Invalid target attribute")?;
    let key = Ref::owned(unsafe { CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), 0x08000100) })?;
    let mut value = std::ptr::null();
    if unsafe { AXUIElementCopyAttributeValue(element.0, key.0, &mut value) } != 0 { return Err("Focused editor does not expose required target state".into()); }
    Ref::owned(value)
}
fn utf16(value: &Ref) -> Result<Vec<u16>, String> {
    if unsafe { CFGetTypeID(value.0) != CFStringGetTypeID() } { return Err("Target text is not readable".into()); }
    let len = unsafe { CFStringGetLength(value.0) };
    if !(0..=4_000_000).contains(&len) { return Err("Target document is too large to revalidate safely".into()); }
    let mut text = vec![0; len as usize]; unsafe { CFStringGetCharacters(value.0, Range { location: 0, length: len }, text.as_mut_ptr()); } Ok(text)
}
fn text(element: &Ref, name: &str) -> Result<String, String> { String::from_utf16(&utf16(&attribute(element, name)?)?).map_err(|_| "Target text has invalid Unicode".into()) }
#[derive(Clone, PartialEq, Eq)] struct Process { pid: i32, birth: (u64, u64) }
fn process(element: &Ref) -> Result<Process, String> {
    let mut pid = 0;
    if unsafe { AXUIElementGetPid(element.0, &mut pid) } != 0 || pid <= 0 || pid == std::process::id() as i32 { return Err("No external focused target".into()); }
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    if unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), std::mem::size_of_val(&info) as i32) } as usize != std::mem::size_of_val(&info) { return Err("Target process identity cannot be verified".into()); }
    Ok(Process { pid, birth: (info.pbi_start_tvsec, info.pbi_start_tvusec) })
}
#[derive(Clone)] struct Target { app: Ref, element: Ref, process: Process, state: TextState }
fn snapshot() -> Result<Target, String> {
    if !unsafe { super::AXIsProcessTrusted() } { return Err("Accessibility access is required for dictation; no input was attempted".into()); }
    let system = Ref::owned(unsafe { AXUIElementCreateSystemWide() })?;
    unsafe { AXUIElementSetMessagingTimeout(system.0, 0.15); }
    let app = attribute(&system, "AXFocusedApplication")?;
    unsafe { AXUIElementSetMessagingTimeout(app.0, 0.15); }
    let element = attribute(&app, "AXFocusedUIElement")?;
    unsafe { AXUIElementSetMessagingTimeout(element.0, 0.15); }
    let role = text(&element, "AXRole")?;
    if !["AXTextField", "AXTextArea", "AXComboBox"].contains(&role.as_str()) { return Err("Focused target is not a supported editor".into()); }
    let subrole = text(&element, "AXSubrole").map_err(|_| "Target security state cannot be verified; cursor output disabled")?;
    if subrole == "AXSecureTextField" { return Err("Secure targets do not accept dictation insertion".into()); }
    let identity = process(&app)?;
    if process(&element)? != identity { return Err("Target application/element identity mismatch".into()); }
    let value = utf16(&attribute(&element, "AXValue")?)?;
    let selection = attribute(&element, "AXSelectedTextRange")?;
    let mut range = Range { location: 0, length: 0 };
    if unsafe { CFGetTypeID(selection.0) != AXValueGetTypeID() || AXValueGetValue(selection.0, 4, (&mut range as *mut Range).cast()) == 0 } || range.location < 0 || range.length < 0 || (range.location as usize).checked_add(range.length as usize).is_none_or(|end| end > value.len()) { return Err("Target selection cannot be verified".into()); }
    let state = TextState { value, selection: (range.location as usize, range.length as usize) };
    Ok(Target { app, element, process: identity, state })
}
fn observe(target: &Target) -> Result<TextState, String> {
    let current = snapshot()?;
    if current.process != target.process || unsafe { CFEqual(current.app.0, target.app.0) == 0 || CFEqual(current.element.0, target.element.0) == 0 } { return Err("Target identity or focus changed; insertion stopped".into()); }
    Ok(current.state)
}
struct NativeBatch<'a>(&'a Target);
impl BatchTarget for NativeBatch<'_> {
    fn observe(&mut self) -> Result<TextState, String> { observe(self.0) }
    fn post(&mut self, before: &TextState, units: &[u16]) -> Result<(), String> {
        if observe(self.0)? != *before { return Err("Target changed at the posting boundary".into()); }
        let down = Ref::owned(unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), 0, true) })?;
        let up = Ref::owned(unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), 0, false) })?;
        unsafe {
            CGEventSetFlags(down.0, 0); CGEventSetFlags(up.0, 0);
            CGEventKeyboardSetUnicodeString(down.0, units.len(), units.as_ptr());
            CGEventKeyboardSetUnicodeString(up.0, 0, std::ptr::null());
            // The accepted contract retains the non-atomic query/post race.
            CGEventPostToPid(self.0.process.pid, down.0); CGEventPostToPid(self.0.process.pid, up.0);
        }
        Ok(()) // Posting alone is never confirmation; observation follows.
    }
}
struct Job { target: Target, attempt: UnicodeAttempt }
#[derive(Default)] struct Adapter { job: Option<Job> }
impl FocusedTarget for Adapter {
    type Target = Target;
    fn snapshot(&mut self) -> Result<Target, String> { snapshot() }
    fn revalidate(&mut self, target: &Target) -> Result<(), String> { if observe(target)? == target.state { Ok(()) } else { Err("Target selection or content changed before final".into()) } }
    fn insert(&mut self, target: &Target, text: &str) -> Result<CommitEvidence, String> {
        if self.job.is_some() { return Err("Previous insertion attempt is still pending".into()); }
        self.job = Some(Job { target: target.clone(), attempt: UnicodeAttempt::new(target.state.clone(), text) });
        Ok(CommitEvidence::Queued)
    }
}
#[derive(Default)] struct State { sink: Dictation<Target>, adapter: Adapter, reader: Option<String>, released: Option<Instant> }
thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }
enum Event { Final { reader: String, source: AudioSource, id: Option<String>, text: String }, Closed(String), Overflow }
static EVENTS: Mutex<VecDeque<Event>> = Mutex::new(VecDeque::new());
fn enqueue(event: Event) { let mut queue = EVENTS.lock().unwrap(); if queue.len() >= 16 { queue.clear(); queue.push_back(Event::Overflow); } else { queue.push_back(event); } }
pub fn enqueue_final(reader: &str, source: AudioSource, value: &serde_json::Value) {
    let text = value.get("text").and_then(|v| v.as_str()).unwrap_or("");
    if text.len() > 1_048_576 { enqueue(Event::Overflow); return; }
    enqueue(Event::Final { reader: reader.into(), source, id: value.get("segment_id").and_then(|v| v.as_str()).map(str::to_owned), text: text.into() });
}
pub fn reader_closed(reader: String) { enqueue(Event::Closed(reader)); }
pub fn begin_and_start(request_capture: impl FnOnce(&str) -> Result<(), String>) -> Result<otoji::dictation::TriggerDecision, String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let result = otoji::dictation::dispatch_ptt_trigger(id.clone(), |id| STATE.with(|state| {
        let mut state = state.borrow_mut(); let State { sink, adapter, reader, released } = &mut *state;
        if adapter.job.is_some() { return Err("Cursor busy: previous insertion is pending; recording continues without another cursor target".into()); }
        sink.begin(id.to_owned(), adapter)?; *reader = None; *released = None; Ok(())
    }), request_capture);
    if result.is_err() { STATE.with(|state| { state.borrow_mut().sink.cancel(&id); }); }
    result
}
pub fn bind_reader(reader_id: String) { STATE.with(|s| { let mut state = s.borrow_mut(); if state.sink.pending_id().is_some() && state.reader.is_none() { state.reader = Some(reader_id); } }); }
pub fn released() { STATE.with(|s| s.borrow_mut().released = Some(Instant::now())); }
pub fn cancel(reason: &str) {
    STATE.with(|s| { let mut state = s.borrow_mut(); if let Some(id) = state.sink.pending_id().map(str::to_owned) { state.sink.cancel(&id); }
        let posted = state.adapter.job.as_ref().is_some_and(|j| j.attempt.attempted_batches() > 0);
        state.adapter.job = None; state.reader = None; state.released = None;
        super::overlay::notify(if posted { "Insertion stopped: outcome unknown; no retry or rollback." } else { reason });
    });
}
pub fn tick() {
    let events = std::mem::take(&mut *EVENTS.lock().unwrap());
    for event in events {
        match event {
            Event::Overflow => cancel("Dictation event queue overflow; no new insertion will be attempted."),
            Event::Closed(reader) => {
                let matches = STATE.with(|s| { let s = s.borrow(); s.sink.pending_id().is_some() && s.reader.as_deref() == Some(&reader) });
                if matches { cancel("Recognizer closed before a correlated final; nothing was inserted."); }
            }
            Event::Final { reader: origin, source, id, text } => STATE.with(|s| {
                let mut state = s.borrow_mut(); if state.reader.as_deref() != Some(&origin) { return; }
                let State { sink, adapter, reader, released } = &mut *state;
                let outcome = sink.commit(adapter, source, "ptt_final", id.as_deref(), &text);
                match outcome {
                    Outcome::Ignored | Outcome::Stale => {},
                    Outcome::Queued => { *reader = None; *released = None; },
                    other => { *reader = None; *released = None; super::overlay::notify(match &other { Outcome::Empty => "No speech text recognized; nothing inserted.", Outcome::Failed(e) => e, _ => "Insertion outcome unknown; no retry." }); }
                }
            }),
        }
    }
    if STATE.with(|s| s.borrow().released.is_some_and(|t| t.elapsed() > Duration::from_secs(30))) { cancel("Final transcription timed out; no insertion will be attempted."); }
    STATE.with(|s| {
        let mut state = s.borrow_mut(); let Some(mut job) = state.adapter.job.take() else { return; };
        static EPOCH: std::sync::OnceLock<Instant> = std::sync::OnceLock::new(); let now_ms = EPOCH.get_or_init(Instant::now).elapsed().as_millis() as u64;
        match job.attempt.tick(&mut NativeBatch(&job.target), now_ms) {
            BatchOutcome::Waiting => state.adapter.job = Some(job),
            BatchOutcome::Confirmed => super::overlay::notify("Expected dictation text observed at the target."),
            BatchOutcome::Failed(e) => super::overlay::notify(&e),
            BatchOutcome::Unknown(_) => super::overlay::notify("Insertion outcome unknown; no retry or rollback."),
        }
    });
}
