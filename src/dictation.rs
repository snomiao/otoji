//! One-shot dictation commits. Native target adapters are injected; this core
//! never moves focus, writes a clipboard, captures audio or retries a write.
use crate::core::AudioSource;

pub trait FocusedTarget {
    type Target;
    fn snapshot(&mut self) -> Result<Self::Target, String>;
    fn revalidate(&mut self, target: &Self::Target) -> Result<(), String>;
    /// Return Confirmed only with observable evidence. A failed/unknown result
    /// is still a consumed attempt; automatic retry could insert twice.
    fn insert(&mut self, target: &Self::Target, text: &str) -> Result<CommitEvidence, String>;
}
#[derive(Debug, PartialEq, Eq)]
pub enum CommitEvidence {
    Queued,
    Confirmed,
    Unknown,
}
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Queued,
    Ignored,
    Stale,
    Empty,
    Confirmed,
    Unknown,
    Failed(String),
}

struct Pending<T> {
    id: String,
    target: T,
}
pub struct Dictation<T> {
    pending: Option<Pending<T>>,
}
impl<T> Default for Dictation<T> {
    fn default() -> Self {
        Self { pending: None }
    }
}
impl<T> Dictation<T> {
    pub fn begin<A: FocusedTarget<Target = T>>(
        &mut self,
        id: String,
        adapter: &mut A,
    ) -> Result<(), String> {
        if self.pending.is_some() {
            return Err("Previous dictation is still finishing; hold again when ready.".into());
        }
        if !valid_segment_id(&id) {
            return Err("Invalid dictation segment identity".into());
        }
        let target = adapter.snapshot()?;
        self.pending = Some(Pending { id, target });
        Ok(())
    }
    pub fn pending_id(&self) -> Option<&str> {
        self.pending.as_ref().map(|p| p.id.as_str())
    }
    pub fn cancel(&mut self, id: &str) -> bool {
        if self.pending_id() == Some(id) {
            self.pending.take();
            true
        } else {
            false
        }
    }
    pub fn commit<A: FocusedTarget<Target = T>>(
        &mut self,
        adapter: &mut A,
        source: AudioSource,
        kind: &str,
        segment_id: Option<&str>,
        text: &str,
    ) -> Outcome {
        if source != AudioSource::Mic || kind != "ptt_final" {
            return Outcome::Ignored;
        }
        if segment_id.is_none() || segment_id != self.pending_id() {
            return Outcome::Stale;
        }
        // Consume before any external effect, including an ambiguous failure.
        let pending = self.pending.take().unwrap();
        if text.is_empty() {
            return Outcome::Empty;
        }
        if let Err(e) = adapter.revalidate(&pending.target) {
            return Outcome::Failed(e);
        }
        match adapter.insert(&pending.target, text) {
            Ok(CommitEvidence::Queued) => Outcome::Queued,
            Ok(CommitEvidence::Confirmed) => Outcome::Confirmed,
            Ok(CommitEvidence::Unknown) => Outcome::Unknown,
            Err(e) => Outcome::Failed(e),
        }
    }
}

pub fn valid_segment_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Clone, PartialEq, Eq)]
    struct Target {
        pid: u32,
        incarnation: u64,
        element: u64,
        caret: usize,
        value: String,
    }
    struct Adapter {
        current: Target,
        writes: usize,
        change_during_validation: bool,
        ambiguous: bool,
    }
    impl Adapter {
        fn new() -> Self {
            Self {
                current: Target {
                    pid: 40,
                    incarnation: 1,
                    element: 2,
                    caret: 0,
                    value: String::new(),
                },
                writes: 0,
                change_during_validation: false,
                ambiguous: false,
            }
        }
    }
    impl FocusedTarget for Adapter {
        type Target = Target;
        fn snapshot(&mut self) -> Result<Target, String> {
            Ok(self.current.clone())
        }
        fn revalidate(&mut self, target: &Target) -> Result<(), String> {
            if self.current != *target {
                return Err("Target identity, focus, selection or contents changed".into());
            }
            if self.change_during_validation {
                self.current.element += 1;
            }
            Ok(())
        }
        fn insert(&mut self, target: &Target, text: &str) -> Result<CommitEvidence, String> {
            // Native adapters must recheck at their mutation boundary too.
            if self.current != *target {
                return Err("Target changed before insertion".into());
            }
            self.writes += 1;
            self.current.value.insert_str(self.current.caret, text);
            if self.ambiguous {
                return Err("Outcome unknown after write".into());
            }
            Ok(CommitEvidence::Confirmed)
        }
    }
    #[test]
    fn fixture_text_commits_once_and_upgrades_never_reinsert() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../test/tray-acceptance.json")).unwrap();
        let text = fixture["synthetic_cursor_case"]["text"].as_str().unwrap();
        let mut a = Adapter::new();
        let mut sink = Dictation::default();
        sink.begin("segment-a".into(), &mut a).unwrap();
        for kind in [
            "partial",
            "final",
            "ptt_partial",
            "ptt_upgrade",
            "ptt_translated",
        ] {
            assert_eq!(
                sink.commit(&mut a, AudioSource::Mic, kind, Some("segment-a"), text),
                Outcome::Ignored
            );
        }
        assert_eq!(
            sink.commit(
                &mut a,
                AudioSource::System,
                "ptt_final",
                Some("segment-a"),
                text
            ),
            Outcome::Ignored
        );
        assert_eq!(
            sink.commit(
                &mut a,
                AudioSource::Mic,
                "ptt_final",
                Some("segment-a"),
                text
            ),
            Outcome::Confirmed
        );
        assert_eq!(
            sink.commit(
                &mut a,
                AudioSource::Mic,
                "ptt_final",
                Some("segment-a"),
                text
            ),
            Outcome::Stale
        );
        assert_eq!(a.current.value, text);
        assert_eq!(a.writes, 1);
    }
    #[test]
    fn changed_pid_incarnation_focus_caret_or_value_fails_closed() {
        for change in 0..5 {
            let mut a = Adapter::new();
            let mut sink = Dictation::default();
            sink.begin("s".into(), &mut a).unwrap();
            match change {
                0 => a.current.pid += 1,
                1 => a.current.incarnation += 1,
                2 => a.current.element += 1,
                3 => a.current.caret += 1,
                _ => a.current.value.push('x'),
            }
            assert!(matches!(
                sink.commit(&mut a, AudioSource::Mic, "ptt_final", Some("s"), "text"),
                Outcome::Failed(_)
            ));
            assert_eq!(a.writes, 0);
        }
    }
    #[test]
    fn mutation_boundary_rechecks_and_ambiguous_writes_are_never_retried() {
        let mut a = Adapter::new();
        let mut sink = Dictation::default();
        sink.begin("s".into(), &mut a).unwrap();
        a.change_during_validation = true;
        assert!(matches!(
            sink.commit(&mut a, AudioSource::Mic, "ptt_final", Some("s"), "text"),
            Outcome::Failed(_)
        ));
        assert_eq!(a.writes, 0);
        a.change_during_validation = false;
        a.ambiguous = true;
        sink.begin("next".into(), &mut a).unwrap();
        assert!(matches!(
            sink.commit(&mut a, AudioSource::Mic, "ptt_final", Some("next"), "雲。"),
            Outcome::Failed(_)
        ));
        assert_eq!(
            sink.commit(&mut a, AudioSource::Mic, "ptt_final", Some("next"), "雲。"),
            Outcome::Stale
        );
        assert_eq!(a.current.value, "雲。");
        assert_eq!(a.writes, 1);
    }
    #[test]
    fn stale_or_uncorrelated_final_cannot_use_the_next_frozen_target() {
        let mut a = Adapter::new();
        let mut sink = Dictation::default();
        sink.begin("old".into(), &mut a).unwrap();
        assert!(sink.cancel("old"));
        sink.begin("new".into(), &mut a).unwrap();
        for id in [Some("old"), None] {
            assert_eq!(
                sink.commit(&mut a, AudioSource::Mic, "ptt_final", id, "wrong"),
                Outcome::Stale
            );
        }
        assert_eq!(a.writes, 0);
        assert_eq!(sink.pending_id(), Some("new"));
        assert!(sink.begin("other".into(), &mut a).is_err());
        assert_eq!(
            sink.commit(&mut a, AudioSource::Mic, "ptt_final", Some("new"), ""),
            Outcome::Empty
        );
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextState {
    pub value: Vec<u16>,
    pub selection: (usize, usize),
}
impl TextState {
    pub fn replacing(&self, units: &[u16]) -> Result<Self, String> {
        let (start, length) = self.selection;
        let end = start
            .checked_add(length)
            .filter(|end| *end <= self.value.len())
            .ok_or("Invalid target selection")?;
        let boundary = |offset: usize| {
            offset == 0
                || offset == self.value.len()
                || !((0xD800..=0xDBFF).contains(&self.value[offset - 1])
                    && (0xDC00..=0xDFFF).contains(&self.value[offset]))
        };
        if !boundary(start) || !boundary(end) {
            return Err("Target selection splits a Unicode scalar".into());
        }
        let mut value = self.value.clone();
        value.splice(start..end, units.iter().copied());
        Ok(Self {
            value,
            selection: (start + units.len(), 0),
        })
    }
}
pub trait BatchTarget {
    /// Read only after validating process incarnation and frozen element/focus.
    fn observe(&mut self) -> Result<TextState, String>;
    /// Revalidate again against `before` at the mutation boundary. Never use
    /// global keyboard posting or a clipboard fallback.
    fn post(&mut self, before: &TextState, units: &[u16]) -> Result<(), String>;
}
#[derive(Debug, PartialEq, Eq)]
pub enum BatchOutcome {
    Waiting,
    Confirmed,
    Failed(String),
    Unknown(String),
}
pub struct UnicodeAttempt {
    chunks: std::collections::VecDeque<Vec<u16>>,
    expected: TextState,
    awaiting: Option<(TextState, u64)>,
    attempts: usize,
    done: bool,
}
impl UnicodeAttempt {
    pub fn new(state: TextState, text: &str) -> Self {
        let mut chunks = std::collections::VecDeque::new();
        let mut chunk = Vec::new();
        for scalar in text.chars() {
            let mut units = [0u16; 2];
            let encoded = scalar.encode_utf16(&mut units);
            if chunk.len() + encoded.len() > 16 {
                chunks.push_back(std::mem::take(&mut chunk));
            }
            chunk.extend_from_slice(encoded);
        }
        if !chunk.is_empty() {
            chunks.push_back(chunk);
        }
        Self {
            chunks,
            expected: state,
            awaiting: None,
            attempts: 0,
            done: false,
        }
    }
    pub fn attempted_batches(&self) -> usize {
        self.attempts
    }
    pub fn tick(&mut self, target: &mut impl BatchTarget, now_ms: u64) -> BatchOutcome {
        if self.done {
            return BatchOutcome::Unknown("Attempt was already consumed".into());
        }
        let current = match target.observe() {
            Ok(state) => state,
            Err(e) => return self.fail(e),
        };
        if let Some((after, deadline)) = &self.awaiting {
            if current == *after {
                self.expected = after.clone();
                self.awaiting = None;
            } else if current == self.expected && now_ms < *deadline {
                return BatchOutcome::Waiting;
            } else {
                return self.fail(
                    "Expected text/focus was not observed; outcome unknown and will not be retried"
                        .into(),
                );
            }
        }
        if current != self.expected {
            return self.fail("Target selection or content changed".into());
        }
        let Some(units) = self.chunks.pop_front() else {
            self.done = true;
            return BatchOutcome::Confirmed;
        };
        let after = match self.expected.replacing(&units) {
            Ok(state) => state,
            Err(e) => return self.fail(e),
        };
        self.awaiting = Some((after, now_ms.saturating_add(500)));
        self.attempts += 1; // Consume before a void/ambiguous native posting.
        if let Err(e) = target.post(&self.expected, &units) {
            return self.fail(e);
        }
        BatchOutcome::Waiting
    }
    fn fail(&mut self, reason: String) -> BatchOutcome {
        self.done = true;
        if self.attempts == 0 {
            BatchOutcome::Failed(reason)
        } else {
            BatchOutcome::Unknown(reason)
        }
    }
}

#[cfg(test)]
mod batch_tests {
    use super::*;
    struct Target {
        state: TextState,
        posts: usize,
        accept: bool,
        changed: bool,
    }
    impl BatchTarget for Target {
        fn observe(&mut self) -> Result<TextState, String> {
            if self.changed {
                Err("Focus changed".into())
            } else {
                Ok(self.state.clone())
            }
        }
        fn post(&mut self, before: &TextState, units: &[u16]) -> Result<(), String> {
            if self.changed || self.state != *before {
                return Err("Mutation-boundary target changed".into());
            }
            self.posts += 1;
            if self.accept {
                self.state = self.state.replacing(units)?;
            }
            Ok(())
        }
    }
    fn target(accept: bool) -> Target {
        Target {
            state: TextState {
                value: "AB".encode_utf16().collect(),
                selection: (1, 0),
            },
            posts: 0,
            accept,
            changed: false,
        }
    }
    #[test]
    fn unicode_batches_preserve_pairs_and_require_observed_text() {
        let text = "雲の庭。🙂 e\u{301} Quartz umbrella, 42.";
        let mut target = target(true);
        let mut attempt = UnicodeAttempt::new(target.state.clone(), text);
        let mut confirmed = false;
        for tick in 0..20 {
            if attempt.tick(&mut target, tick * 100) == BatchOutcome::Confirmed {
                confirmed = true;
                break;
            }
        }
        assert!(confirmed);
        assert_eq!(
            String::from_utf16(&target.state.value).unwrap(),
            format!("A{text}B")
        );
        let posts = target.posts;
        assert!(matches!(
            attempt.tick(&mut target, 999),
            BatchOutcome::Unknown(_)
        ));
        assert_eq!(target.posts, posts);
    }
    #[test]
    fn invalid_utf16_selection_fails_before_any_native_attempt() {
        let mut target = self::target(true);
        target.state = TextState {
            value: "🙂".encode_utf16().collect(),
            selection: (1, 0),
        };
        let mut attempt = UnicodeAttempt::new(target.state.clone(), "x");
        assert!(matches!(
            attempt.tick(&mut target, 0),
            BatchOutcome::Failed(_)
        ));
        assert_eq!(target.posts, 0);
    }
    #[test]
    fn unknown_batch_and_focus_changes_never_retry_or_send_remaining_text() {
        let mut target = target(false);
        let mut attempt =
            UnicodeAttempt::new(target.state.clone(), "text longer than one unicode batch");
        assert_eq!(attempt.tick(&mut target, 0), BatchOutcome::Waiting);
        assert!(matches!(
            attempt.tick(&mut target, 500),
            BatchOutcome::Unknown(_)
        ));
        assert_eq!(target.posts, 1);
        attempt.tick(&mut target, 1_000);
        assert_eq!(target.posts, 1);
        let mut target = self::target(true);
        let mut attempt =
            UnicodeAttempt::new(target.state.clone(), "text longer than one unicode batch");
        attempt.tick(&mut target, 0);
        target.changed = true;
        assert!(matches!(
            attempt.tick(&mut target, 100),
            BatchOutcome::Unknown(_)
        ));
        assert_eq!(target.posts, 1);
    }
}

pub struct TriggerDecision {
    pub segment_id: String,
    pub cursor_armed: bool,
    pub cursor_notice: Option<String>,
}
/// Cursor eligibility is an independent output decision. An unavailable target
/// never prevents an explicit PTT capture request or source-tagged retention.
pub fn dispatch_ptt_trigger(
    segment_id: String,
    prepare_cursor: impl FnOnce(&str) -> Result<(), String>,
    request_capture: impl FnOnce(&str) -> Result<(), String>,
) -> Result<TriggerDecision, String> {
    let cursor_notice = prepare_cursor(&segment_id).err();
    request_capture(&segment_id)?;
    Ok(TriggerDecision {
        segment_id,
        cursor_armed: cursor_notice.is_none(),
        cursor_notice,
    })
}

#[cfg(test)]
mod dispatcher_tests {
    use super::*;
    #[test]
    fn unsupported_target_keeps_capture_and_retention_eligible_without_posts() {
        struct Unsupported {
            snapshots: usize,
            posts: usize,
        }
        impl FocusedTarget for Unsupported {
            type Target = ();
            fn snapshot(&mut self) -> Result<(), String> {
                self.snapshots += 1;
                Err("Target security state unverifiable".into())
            }
            fn revalidate(&mut self, _: &()) -> Result<(), String> {
                panic!("no target was armed")
            }
            fn insert(&mut self, _: &(), _: &str) -> Result<CommitEvidence, String> {
                self.posts += 1;
                Ok(CommitEvidence::Unknown)
            }
        }
        let mut adapter = Unsupported {
            snapshots: 0,
            posts: 0,
        };
        let mut sink = Dictation::default();
        let mut capture = Vec::new();
        let decision = dispatch_ptt_trigger(
            "mic-a".into(),
            |id| sink.begin(id.into(), &mut adapter),
            |id| {
                capture.push((AudioSource::Mic, id.to_owned()));
                Ok(())
            },
        )
        .unwrap();
        assert!(!decision.cursor_armed);
        assert!(decision.cursor_notice.is_some());
        assert_eq!(capture, [(AudioSource::Mic, "mic-a".into())]);
        assert_eq!(
            sink.commit(
                &mut adapter,
                AudioSource::Mic,
                "ptt_final",
                Some("mic-a"),
                "Retained speech."
            ),
            Outcome::Stale
        );
        assert_eq!(adapter.snapshots, 1);
        assert_eq!(adapter.posts, 0);
    }
}
