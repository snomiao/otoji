//! Foreground, one-origin loopback transport for an explicitly opted-in Qwen session.
//! No microphone, persistence, automatic retry or user-specified upstream URLs.
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::{env, sync::Arc, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::timeout,
};
use tokio_tungstenite::{
    accept_hdr_async_with_config, connect_async_with_config,
    tungstenite::{
        client::IntoClientRequest,
        handshake::server::{Request, Response},
        http::{HeaderValue, StatusCode},
        protocol::WebSocketConfig,
        Message,
    },
    MaybeTlsStream, WebSocketStream,
};
use url::Url;

const HOST: &str = "127.0.0.1:17873";
const MAX_FRAME: usize = 256 * 1024;
const CONNECT: Duration = Duration::from_secs(10);
const IDLE: Duration = Duration::from_secs(35);
const WRITE: Duration = Duration::from_secs(5);
const CAP: Duration = Duration::from_secs(11 * 60);
const ERROR: &str = r#"{"type":"error"}"#;
type Client = WebSocketStream<TcpStream>;
type Provider = WebSocketStream<MaybeTlsStream<TcpStream>>;

fn allowed_origin(origin: &str) -> bool {
    let Ok(parsed) = Url::parse(origin) else {
        return false;
    };
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    parsed.has_host()
        && parsed.port() != Some(0)
        && (parsed.scheme() == "https" || (local && parsed.scheme() == "http"))
        && parsed.origin().ascii_serialization() == origin
}
fn allowed_request(req: &Request, origin: &str) -> bool {
    let one = |key, expected: &str| {
        let mut all = req.headers().get_all(key).iter();
        all.next()
            .is_some_and(|v| v.as_bytes() == expected.as_bytes())
            && all.next().is_none()
    };
    req.uri() == "/stream" && one("host", HOST) && one("origin", origin)
}
fn config() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME))
}

struct Destination {
    request: Request,
    model: String,
    live: bool,
}
fn destination(input: &str) -> Option<Destination> {
    if input.len() > 8192 {
        return None;
    }
    let data: Value = serde_json::from_str(input).ok()?;
    if data.as_object()?.len() != 5 || data["type"] != "connect" {
        return None;
    }
    let region = data["region"].as_str()?;
    let workspace = data["workspace"].as_str()?;
    let token = data["token"].as_str()?;
    let model = data["model"].as_str()?;
    if !matches!(region, "cn-beijing" | "ap-southeast-1")
        || !(1..=63).contains(&workspace.len())
        || workspace.starts_with('-')
        || workspace.ends_with('-')
        || !workspace
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        || !(1..=4096).contains(&token.len())
        || !token.bytes().all(|b| b.is_ascii_graphic())
    {
        return None;
    }
    let live = match model {
        "qwen-audio-3.1-asr-flash-streaming" | "qwen-audio-3.1-asr-flash-message" => false,
        "qwen3.8-livetranslate-flash-realtime" | "qwen3.5-livetranslate-flash-realtime" => true,
        _ => return None,
    };
    let path = if live {
        format!("realtime?model={model}")
    } else {
        "inference".to_owned()
    };
    let mut request = format!("wss://{workspace}.{region}.maas.aliyuncs.com/api-ws/v1/{path}")
        .into_client_request()
        .ok()?;
    let mut auth = HeaderValue::from_str(&format!("Bearer {token}")).ok()?;
    auth.set_sensitive(true);
    request.headers_mut().insert("Authorization", auth);
    Some(Destination {
        request,
        model: model.to_owned(),
        live,
    })
}

// Refuse a second task on the same connection and prevent the inference endpoint
// from being repurposed for another model, task or input modality.
struct Task {
    model: String,
    live: bool,
    started: bool,
    finished: bool,
}
impl Task {
    fn text_only(&self, session: &Value) -> bool {
        let Some(fields) = session.as_object() else {
            return false;
        };
        let only = |key: &str, value: &str| {
            session[key]
                .as_array()
                .is_some_and(|v| v.len() == 1 && v[0] == value)
        };
        match self.model.as_str() {
            "qwen3.8-livetranslate-flash-realtime" => {
                only("input_modalities", "audio")
                    && only("output_modalities", "text")
                    && fields.keys().all(|k| {
                        matches!(
                            k.as_str(),
                            "input_modalities" | "output_modalities" | "translation" | "audio"
                        )
                    })
                    && session["audio"]
                        .as_object()
                        .is_some_and(|a| a.len() == 1 && a.contains_key("input"))
            }
            "qwen3.5-livetranslate-flash-realtime" => {
                only("modalities", "text")
                    && fields.keys().all(|k| {
                        matches!(
                            k.as_str(),
                            "modalities"
                                | "sample_rate"
                                | "input_audio_format"
                                | "turn_detection"
                                | "translation"
                                | "input_audio_transcription"
                        )
                    })
            }
            _ => false,
        }
    }
    fn accept(&mut self, msg: &Message) -> bool {
        if self.finished {
            return false;
        }
        if let Message::Binary(frame) = msg {
            return !self.live
                && self.started
                && (2..=3200).contains(&frame.len())
                && frame.len() % 2 == 0;
        }
        let Message::Text(text) = msg else {
            return false;
        };
        if text.len() > 8192 {
            return false;
        }
        let Ok(data) = serde_json::from_str::<Value>(text) else {
            return false;
        };
        if self.live {
            match data["type"].as_str() {
                Some("session.update") if !self.started && self.text_only(&data["session"]) => {
                    self.started = true
                }
                Some("input_audio_buffer.append") if self.started => {
                    return data["audio"]
                        .as_str()
                        .is_some_and(|a| !a.is_empty() && a.len() <= 4268)
                }
                Some("session.finish") if self.started => self.finished = true,
                _ => return false,
            }
        } else {
            match data["header"]["action"].as_str() {
                Some("run-task")
                    if !self.started
                        && data["payload"]["model"] == self.model
                        && data["payload"]["task_group"] == "audio"
                        && data["payload"]["task"] == "asr"
                        && data["payload"]["function"] == "recognition" =>
                {
                    self.started = true
                }
                Some("finish-task") if self.started => self.finished = true,
                _ => return false,
            }
        }
        true
    }
}

async fn forward(client: &mut Client, mut provider: Provider, mut task: Task) -> Option<()> {
    timeout(WRITE, client.send(Message::text(r#"{"type":"connected"}"#)))
        .await
        .ok()?
        .ok()?;
    loop {
        tokio::select! {
            frame=client.next()=>match frame?.ok()?{
                Message::Close(_)=>return Some(()),
                Message::Ping(_)|Message::Pong(_)=>continue,
                msg if task.accept(&msg)=>timeout(WRITE,provider.send(msg)).await.ok()?.ok()?,
                _=>return None,
            },
            frame=provider.next()=>match frame?.ok()?{
                Message::Ping(_)|Message::Pong(_)=>continue,
                Message::Close(_)=>return Some(()),
                msg=>timeout(WRITE,client.send(msg)).await.ok()?.ok()?,
            },
            _=tokio::time::sleep(IDLE)=>return None,
        }
    }
}
async fn connect(client: &mut Client) -> Option<()> {
    let Destination {
        request,
        model,
        live,
    } = {
        let Message::Text(first) = timeout(CONNECT, client.next()).await.ok()??.ok()? else {
            return None;
        };
        destination(&first)?
    };
    // connect_async_with_config does a single TLS handshake without following redirects.
    let (provider, _) = timeout(
        CONNECT,
        connect_async_with_config(request, Some(config()), true),
    )
    .await
    .ok()?
    .ok()?;
    forward(
        client,
        provider,
        Task {
            model,
            live,
            started: false,
            finished: false,
        },
    )
    .await
}
async fn accept(stream: TcpStream, origin: Arc<str>) -> Option<Client> {
    let handshake = accept_hdr_async_with_config(
        stream,
        move |req: &Request, res: Response| {
            if allowed_request(req, &origin) {
                Ok(res)
            } else {
                Err(tokio_tungstenite::tungstenite::http::Response::builder()
                    .status(StatusCode::FORBIDDEN)
                    .body(None)
                    .unwrap())
            }
        },
        Some(config()),
    );
    timeout(CONNECT, handshake).await.ok()?.ok()
}
async fn serve(stream: TcpStream, origin: Arc<str>) {
    if let Some(mut client) = accept(stream, origin).await {
        if !matches!(timeout(CAP, connect(&mut client)).await, Ok(Some(()))) {
            let _ = timeout(WRITE, client.send(Message::text(ERROR))).await;
        }
        let _ = timeout(WRITE, client.close(None)).await;
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> std::io::Result<()> {
    let mut args = env::args().skip(1);
    let Some(origin) = args
        .next()
        .filter(|s| allowed_origin(s) && args.next().is_none())
    else {
        eprintln!(
            "Usage: otoji-live-relay https://otoji.org (one exact dashboard origin, no path)"
        );
        std::process::exit(2)
    };
    let origin: Arc<str> = origin.into();
    let listener = TcpListener::bind(HOST).await?;
    let mut sessions = JoinSet::new();
    loop {
        let (stream, _) = listener.accept().await?;
        while sessions.try_join_next().is_some() {}
        if sessions.len() < 8 {
            sessions.spawn(serve(stream, origin.clone()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio_tungstenite::{accept_async, client_async, connect_async};
    const ORIGIN: &str = "https://otoji.org";
    const MODEL: &str = "qwen-audio-3.1-asr-flash-streaming";

    fn options() -> Value {
        json!({"type":"connect","region":"ap-southeast-1","workspace":"ws-example","token":"mock-secret","model":MODEL})
    }
    fn request() -> Request {
        let mut req = format!("ws://{HOST}/stream").into_client_request().unwrap();
        *req.uri_mut() = "/stream".parse().unwrap();
        req.headers_mut()
            .insert("origin", HeaderValue::from_static(ORIGIN));
        req
    }
    #[test]
    fn exact_host_origin_and_path_only() {
        assert!(allowed_origin(ORIGIN));
        assert!(allowed_origin("http://127.0.0.1:17860"));
        for bad in [
            "*",
            "http://otoji.org",
            "https://otoji.org/",
            "https://u@otoji.org",
            "https://otoji.org#a",
            "https://otoji.org:0",
        ] {
            assert!(!allowed_origin(bad))
        }
        let mut req = request();
        assert!(allowed_request(&req, ORIGIN));
        assert!(!allowed_request(&req, "https://example.org"));
        req.headers_mut()
            .append("origin", HeaderValue::from_static(ORIGIN));
        assert!(!allowed_request(&req, ORIGIN));
        let mut req = request();
        req.headers_mut()
            .insert("host", HeaderValue::from_static("example.org"));
        assert!(!allowed_request(&req, ORIGIN));
        let mut req = request();
        *req.uri_mut() = "/stream?token=not-allowed".parse().unwrap();
        assert!(!allowed_request(&req, ORIGIN));
    }

    #[test]
    fn pinned_hosts_and_sensitive_auth_header() {
        for (model, live) in [
            (MODEL, false),
            ("qwen-audio-3.1-asr-flash-message", false),
            ("qwen3.8-livetranslate-flash-realtime", true),
            ("qwen3.5-livetranslate-flash-realtime", true),
        ] {
            let mut input = options();
            input["model"] = model.into();
            let dest = destination(&input.to_string()).unwrap();
            assert_eq!(dest.live, live);
            let uri = dest.request.uri();
            assert_eq!(uri.scheme_str(), Some("wss"));
            assert_eq!(
                uri.host(),
                Some("ws-example.ap-southeast-1.maas.aliyuncs.com")
            );
            if live {
                assert_eq!(uri.path(), "/api-ws/v1/realtime");
                assert_eq!(uri.query().unwrap(), format!("model={model}"));
            } else {
                assert_eq!(uri.path(), "/api-ws/v1/inference");
                assert_eq!(uri.query(), None);
            }
            let auth = &dest.request.headers()["authorization"];
            assert_eq!(auth, "Bearer mock-secret");
            assert!(auth.is_sensitive());
            assert!(!format!("{:?}", dest.request).contains("mock-secret"));
        }
        for (field, bad) in [
            ("token", "line\nbreak"),
            ("workspace", "other.host"),
            ("workspace", "a/../b"),
            ("region", "foreign"),
            ("model", "unknown"),
            ("type", "start"),
            ("endpoint", "https://example.org"),
        ] {
            let mut input = options();
            input[field] = bad.into();
            assert!(destination(&input.to_string()).is_none())
        }
        assert!(destination(&"x".repeat(9000)).is_none());
    }
    fn task() -> Task {
        Task {
            model: MODEL.into(),
            live: false,
            started: false,
            finished: false,
        }
    }
    fn begin(model: &str) -> Message {
        Message::text(
            json!({"header":{"action":"run-task"},"payload":{
                "task_group":"audio","task":"asr","function":"recognition","model":model
            }})
            .to_string(),
        )
    }
    #[test]
    fn accepts_one_matching_task_with_bounded_audio() {
        let mut t = task();
        let frame = Message::binary(vec![0; 3200]);
        assert!(!t.accept(&frame));
        assert!(!t.accept(&begin("different")));
        assert!(t.accept(&begin(MODEL)));
        assert!(!t.accept(&begin(MODEL)));
        assert!(!t.accept(&Message::binary(vec![0; 3202])));
        assert!(!t.accept(&Message::binary(vec![1])));
        assert!(t.accept(&frame));
        assert!(t.accept(&Message::text(r#"{"header":{"action":"finish-task"}}"#)));
        assert!(!t.accept(&frame));
        let mut t = Task {
            model: "qwen3.8-livetranslate-flash-realtime".into(),
            live: true,
            ..task()
        };
        let update = |config: Value| {
            Message::text(json!({"type":"session.update","session":config}).to_string())
        };
        let mut config = json!({"input_modalities":["audio"],"output_modalities":["text"],"audio":{"input":{"format":{"type":"pcm","sample_rate":16000}}},"translation":{"language":"en"}});
        assert!(!t.accept(&update(json!({}))));
        for (key, value) in [
            ("input_modalities", json!(["audio", "video"])),
            ("output_modalities", json!(["text", "audio"])),
            ("modalities", json!(["audio"])),
            ("audio", json!({"output":{"voice":"default"}})),
            ("enable_voice_clone", json!(true)),
        ] {
            let mut invalid = config.clone();
            invalid[key] = value;
            assert!(!t.accept(&update(invalid)));
        }
        assert!(t.accept(&update(config.take())));
        let mut legacy = Task {
            model: "qwen3.5-livetranslate-flash-realtime".into(),
            live: true,
            ..task()
        };
        assert!(!legacy.accept(&update(json!({"modalities":["text","audio"]}))));
        assert!(!legacy.accept(&update(
            json!({"modalities":["text"],"output_modalities":["audio"]})
        )));
        assert!(legacy.accept(&update(
            json!({"modalities":["text"],"translation":{"language":"zh"}})
        )));
        assert!(!t.accept(&frame));
        assert!(t.accept(&Message::text(
            r#"{"type":"input_audio_buffer.append","audio":"AAA="}"#
        )));
        assert!(t.accept(&Message::text(r#"{"type":"session.finish"}"#)));
        assert!(!t.accept(&Message::text(r#"{"type":"session.update"}"#)));
    }

    #[tokio::test]
    async fn loopback_only_bridge_preserves_frames_and_cancels() {
        let browser_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let fake_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = browser_listener.local_addr().unwrap();
        let fake = fake_listener.local_addr().unwrap();
        let relay = tokio::spawn(async move {
            let (tcp, _) = browser_listener.accept().await.unwrap();
            let mut browser = accept(tcp, ORIGIN.into()).await.unwrap();
            let (provider, _) = connect_async(format!("ws://{fake}/")).await.unwrap();
            forward(&mut browser, provider, task()).await
        });
        let tcp = TcpStream::connect(local).await.unwrap();
        let mut request = format!("ws://{HOST}/stream").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_static(ORIGIN));
        let (mut browser, _) = client_async(request, tcp).await.unwrap();
        let mut upstream = accept_async(fake_listener.accept().await.unwrap().0)
            .await
            .unwrap();
        assert_eq!(
            browser.next().await.unwrap().unwrap(),
            Message::text(r#"{"type":"connected"}"#)
        );
        let pcm = Message::binary(vec![9, 1]);
        for msg in [begin(MODEL), pcm] {
            browser.send(msg.clone()).await.unwrap();
            assert_eq!(upstream.next().await.unwrap().unwrap(), msg);
        }
        let response = Message::text(r#"{"text":"test"}"#);
        upstream.send(response.clone()).await.unwrap();
        assert_eq!(browser.next().await.unwrap().unwrap(), response);
        browser.close(None).await.unwrap();
        assert_eq!(
            timeout(Duration::from_secs(2), relay)
                .await
                .unwrap()
                .unwrap(),
            Some(())
        );
    }
}
