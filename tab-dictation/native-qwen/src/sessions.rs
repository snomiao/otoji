//! Incremental decoding sessions for `POST /stream` (see STREAMING.md).
//! Std only, so the contract can be tested without Metal: `rustc --test`.
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub const MAX_SESSIONS: usize = 4;
pub const MAX_SAMPLES: usize = 16000 * 30;
pub const IDLE: Duration = Duration::from_secs(30);

/// The decoder operations a session needs. Implemented by the Qwen engine
/// with `init_streaming`, `feed_audio` and `finish_streaming`.
pub trait Streamer {
    type State;
    fn open(&mut self) -> Result<Self::State, ()>;
    /// Returns the whole-utterance hypothesis when a chunk was decoded.
    fn feed(&mut self, state: &mut Self::State, audio: &[f32]) -> Result<Option<String>, ()>;
    fn finish(&mut self, state: &mut Self::State) -> Result<String, ()>;
    /// Zero any audio the state still holds.
    fn wipe(&mut self, state: &mut Self::State);
}

#[derive(Debug, PartialEq, Eq)]
pub enum Request {
    Feed {
        session: String,
        seq: u64,
        offset: u64,
        last: bool,
    },
    Cancel {
        session: String,
    },
}

/// Parse `/stream?...` and `/stream/cancel?...`. Unknown or repeated keys fail.
pub fn parse(url: &str) -> Option<Request> {
    let (path, query) = url.split_once('?')?;
    let (mut session, mut seq, mut offset, mut last) = (None, None, None, None);
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=')?;
        let number = || -> Option<u64> {
            (!value.is_empty() && value.len() <= 12 && value.bytes().all(|b| b.is_ascii_digit()))
                .then(|| value.parse().ok())
                .flatten()
        };
        let slot = match key {
            "session"
                if value.len() == 32
                    && value
                        .bytes()
                        .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) =>
            {
                session.replace(value.to_owned()).is_none()
            }
            "seq" => seq.replace(number()?).is_none(),
            "offset" => offset.replace(number()?).is_none(),
            "final" if value == "1" => last.replace(true).is_none(),
            _ => false,
        };
        if !slot {
            return None;
        }
    }
    let session = session?;
    match path {
        "/stream" => Some(Request::Feed {
            session,
            seq: seq?,
            offset: offset?,
            last: last.unwrap_or(false),
        }),
        "/stream/cancel" if seq.is_none() && offset.is_none() && last.is_none() => {
            Some(Request::Cancel { session })
        }
        _ => None,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Reply {
    pub text: String,
    pub stable: String,
    pub revision: u64,
    pub last: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Ok(Reply),
    Cancelled,
    Bad,      // 400
    Conflict, // 409
    TooLarge, // 413
    Busy,     // 429
    Failed,   // 500
}

impl Outcome {
    pub fn status(&self) -> u16 {
        match self {
            Outcome::Ok(_) => 200,
            Outcome::Cancelled => 204,
            Outcome::Bad => 400,
            Outcome::Conflict => 409,
            Outcome::TooLarge => 413,
            Outcome::Busy => 429,
            Outcome::Failed => 500,
        }
    }
}

struct Session<S> {
    state: S,
    seq: u64,
    offset: u64,
    text: String,
    revision: u64,
    last: Instant,
}

pub struct Sessions<S> {
    open: HashMap<String, Session<S>>,
}

impl<S> Default for Sessions<S> {
    fn default() -> Self {
        Self {
            open: HashMap::new(),
        }
    }
}

/// Longest common prefix on a char boundary.
fn common(a: &str, b: &str) -> String {
    a.chars()
        .zip(b.chars())
        .take_while(|(x, y)| x == y)
        .map(|(x, _)| x)
        .collect()
}

impl<S> Sessions<S> {
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.open.len()
    }

    fn drop_one<T: Streamer<State = S>>(&mut self, engine: &mut T, id: &str) {
        if let Some(mut s) = self.open.remove(id) {
            engine.wipe(&mut s.state);
        }
    }

    /// Drop everything, e.g. when the engine unloads.
    pub fn clear<T: Streamer<State = S>>(&mut self, engine: &mut T) {
        let ids: Vec<_> = self.open.keys().cloned().collect();
        for id in ids {
            self.drop_one(engine, &id);
        }
    }

    pub fn expire<T: Streamer<State = S>>(&mut self, engine: &mut T, now: Instant) {
        let old: Vec<_> = self
            .open
            .iter()
            .filter(|(_, s)| now.saturating_duration_since(s.last) >= IDLE)
            .map(|(k, _)| k.clone())
            .collect();
        for id in old {
            self.drop_one(engine, &id);
        }
    }

    pub fn handle<T: Streamer<State = S>>(
        &mut self,
        engine: &mut T,
        request: Request,
        pcm: &[i16],
        now: Instant,
    ) -> Outcome {
        self.expire(engine, now);
        let (session, seq, offset, last) = match request {
            Request::Cancel { session } => {
                self.drop_one(engine, &session);
                return Outcome::Cancelled;
            }
            Request::Feed {
                session,
                seq,
                offset,
                last,
            } => (session, seq, offset, last),
        };
        if pcm.is_empty() && !last {
            return Outcome::Bad;
        }
        if !self.open.contains_key(&session) {
            if seq != 0 || offset != 0 {
                return Outcome::Conflict;
            }
            if self.open.len() >= MAX_SESSIONS {
                return Outcome::Busy;
            }
            let Ok(state) = engine.open() else {
                return Outcome::Failed;
            };
            self.open.insert(
                session.clone(),
                Session {
                    state,
                    seq: 0,
                    offset: 0,
                    text: String::new(),
                    revision: 0,
                    last: now,
                },
            );
        }
        let s = self.open.get_mut(&session).expect("inserted above");
        // Duplicate, stale, out of order or overlapping input poisons the session.
        if seq != s.seq || offset != s.offset {
            self.drop_one(engine, &session);
            return Outcome::Conflict;
        }
        if s.offset as usize + pcm.len() > MAX_SAMPLES {
            self.drop_one(engine, &session);
            return Outcome::TooLarge;
        }
        s.seq += 1;
        s.offset += pcm.len() as u64;
        s.last = now;
        let mut audio: Vec<f32> = pcm.iter().map(|&v| f32::from(v) / 32768.).collect();
        let fed = if audio.is_empty() {
            Ok(None)
        } else {
            engine.feed(&mut s.state, &audio)
        };
        audio.fill(0.);
        let text = match fed.and_then(|t| {
            if last {
                engine.finish(&mut s.state).map(Some)
            } else {
                Ok(t)
            }
        }) {
            Ok(t) => t,
            Err(()) => {
                self.drop_one(engine, &session);
                return Outcome::Failed;
            }
        };
        let previous = s.text.clone();
        if let Some(text) = text {
            let text = text.trim().to_owned();
            if text != s.text {
                s.revision += 1;
                s.text = text;
            }
        }
        let text = s.text.clone();
        let reply = Reply {
            stable: common(&previous, &text),
            text,
            revision: s.revision,
            last,
        };
        if last {
            self.drop_one(engine, &session);
        }
        Outcome::Ok(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fake decoder: emits one word per full chunk of 4 samples.
    #[derive(Default)]
    struct Fake {
        opened: usize,
        wiped: usize,
        fail: bool,
    }
    struct St {
        audio: Vec<f32>,
        chunks: usize,
    }
    impl Streamer for Fake {
        type State = St;
        fn open(&mut self) -> Result<St, ()> {
            self.opened += 1;
            Ok(St {
                audio: vec![],
                chunks: 0,
            })
        }
        fn feed(&mut self, s: &mut St, a: &[f32]) -> Result<Option<String>, ()> {
            if self.fail {
                return Err(());
            }
            s.audio.extend_from_slice(a);
            let n = s.audio.len() / 4;
            if n == s.chunks {
                return Ok(None);
            }
            s.chunks = n;
            Ok(Some(vec!["w"; n].join(" ")))
        }
        fn finish(&mut self, s: &mut St) -> Result<String, ()> {
            Ok(format!("final {}", s.audio.len()))
        }
        fn wipe(&mut self, s: &mut St) {
            s.audio.fill(0.);
            self.wiped += 1;
        }
    }
    const ID: &str = "0123456789abcdef0123456789abcdef";
    fn feed(seq: u64, offset: u64, last: bool) -> Request {
        Request::Feed {
            session: ID.into(),
            seq,
            offset,
            last,
        }
    }
    fn ok(o: Outcome) -> Reply {
        match o {
            Outcome::Ok(r) => r,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn split_delivery_and_final_flush() {
        let (mut e, mut s, t) = (Fake::default(), Sessions::default(), Instant::now());
        let r = ok(s.handle(&mut e, feed(0, 0, false), &[1, 2, 3], t));
        assert_eq!((r.text.as_str(), r.revision), ("", 0));
        let r = ok(s.handle(&mut e, feed(1, 3, false), &[4, 5], t));
        assert_eq!((r.text.as_str(), r.revision), ("w", 1));
        let r = ok(s.handle(&mut e, feed(2, 5, false), &[6, 7, 8], t));
        assert_eq!(
            (r.text.as_str(), r.stable.as_str(), r.revision),
            ("w w", "w", 2)
        );
        let r = ok(s.handle(&mut e, feed(3, 8, true), &[9], t));
        assert_eq!((r.text.as_str(), r.last, r.revision), ("final 9", true, 3));
        assert_eq!((s.len(), e.wiped), (0, 1));
    }

    #[test]
    fn short_tail_and_empty_final() {
        let (mut e, mut s, t) = (Fake::default(), Sessions::default(), Instant::now());
        assert_eq!(
            ok(s.handle(&mut e, feed(0, 0, true), &[7], t)).text,
            "final 1"
        );
        let (mut e, mut s) = (Fake::default(), Sessions::default());
        ok(s.handle(&mut e, feed(0, 0, false), &[1], t));
        assert_eq!(
            ok(s.handle(&mut e, feed(1, 1, true), &[], t)).text,
            "final 1"
        );
        // An empty non-final body is malformed.
        assert_eq!(s.handle(&mut e, feed(0, 0, false), &[], t), Outcome::Bad);
    }

    #[test]
    fn overlap_duplicate_and_out_of_order_drop_the_session() {
        let t = Instant::now();
        for bad in [
            feed(1, 2, false),
            feed(0, 0, false),
            feed(2, 3, false),
            feed(1, 4, false),
        ] {
            let (mut e, mut s) = (Fake::default(), Sessions::default());
            ok(s.handle(&mut e, feed(0, 0, false), &[1, 2, 3], t));
            assert_eq!(s.handle(&mut e, bad, &[1], t), Outcome::Conflict);
            assert_eq!(s.len(), 0);
            // A later request for the dropped session is stale too.
            assert_eq!(
                s.handle(&mut e, feed(1, 3, false), &[1], t),
                Outcome::Conflict
            );
        }
        // Unknown sessions only open at seq 0, offset 0.
        let (mut e, mut s) = (Fake::default(), Sessions::<St>::default());
        assert_eq!(
            s.handle(&mut e, feed(0, 5, false), &[1], t),
            Outcome::Conflict
        );
        assert_eq!(e.opened, 0);
    }

    #[test]
    fn cancel_releases_and_is_idempotent() {
        let (mut e, mut s, t) = (Fake::default(), Sessions::default(), Instant::now());
        ok(s.handle(&mut e, feed(0, 0, false), &[1], t));
        let cancel = || Request::Cancel { session: ID.into() };
        assert_eq!(s.handle(&mut e, cancel(), &[], t), Outcome::Cancelled);
        assert_eq!(s.handle(&mut e, cancel(), &[], t), Outcome::Cancelled);
        assert_eq!((s.len(), e.wiped), (0, 1));
    }

    #[test]
    fn limits_and_expiry() {
        let t = Instant::now();
        let (mut e, mut s) = (Fake::default(), Sessions::default());
        for i in 0..MAX_SESSIONS {
            let r = Request::Feed {
                session: format!("{i:032x}"),
                seq: 0,
                offset: 0,
                last: false,
            };
            ok(s.handle(&mut e, r, &[1], t));
        }
        assert_eq!(s.handle(&mut e, feed(0, 0, false), &[1], t), Outcome::Busy);
        // Abandoned sessions expire and free their slots.
        ok(s.handle(&mut e, feed(0, 0, false), &[1], t + IDLE));
        assert_eq!(s.len(), 1);
        assert_eq!(e.wiped, MAX_SESSIONS);
        // Audio limit.
        let (mut e, mut s) = (Fake::default(), Sessions::default());
        let big = vec![0i16; MAX_SAMPLES];
        ok(s.handle(&mut e, feed(0, 0, false), &big, t));
        assert_eq!(
            s.handle(&mut e, feed(1, MAX_SAMPLES as u64, false), &[1], t),
            Outcome::TooLarge
        );
        assert_eq!(s.len(), 0);
    }

    #[test]
    fn failure_drops_the_session() {
        let (mut e, mut s, t) = (
            Fake {
                fail: true,
                ..Default::default()
            },
            Sessions::default(),
            Instant::now(),
        );
        assert_eq!(
            s.handle(&mut e, feed(0, 0, false), &[1], t),
            Outcome::Failed
        );
        assert_eq!((s.len(), e.wiped), (0, 1));
    }

    #[test]
    fn stable_prefix_is_char_safe() {
        assert_eq!(common("你好世界", "你好吗"), "你好");
        assert_eq!(common("", "a"), "");
    }

    #[test]
    fn query_parsing() {
        let q = format!("/stream?session={ID}&seq=2&offset=640&final=1");
        assert_eq!(
            parse(&q),
            Some(Request::Feed {
                session: ID.into(),
                seq: 2,
                offset: 640,
                last: true
            })
        );
        assert_eq!(
            parse(&format!("/stream/cancel?session={ID}")),
            Some(Request::Cancel { session: ID.into() })
        );
        for bad in [
            "/stream".to_owned(),
            format!("/stream?session={ID}&seq=1"),
            format!("/stream?session={ID}&seq=1&offset=2&seq=3"),
            format!("/stream?session={ID}&seq=-1&offset=0"),
            format!("/stream?session={ID}&seq=0&offset=0&final=0"),
            format!("/stream?session={}&seq=0&offset=0", ID.to_uppercase()),
            format!("/stream?session={ID}&seq=0&offset=0&lang=en"),
            format!("/stream/cancel?session={ID}&seq=0"),
            format!("/decode?session={ID}&seq=0&offset=0"),
        ] {
            assert_eq!(parse(&bad), None, "{bad}");
        }
    }
}
