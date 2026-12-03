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
    Confirmed,
    Unknown,
}
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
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
