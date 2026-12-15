//! Explicit file-only client for Otoji's private dictation service.
use anyhow::{anyhow, bail, ensure, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::{
    env,
    ffi::OsString,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::{interval, timeout, MissedTickBehavior};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
};
use url::Url;

const USAGE: &str = "Usage: otoji-connect [--local] status | open | transcribe FILE.wav
Default: dashboard in $OTOJI_HOME/remote-url or $XDG_DATA_HOME/otoji/remote-url
--local: browser dashboard at http://127.0.0.1:${OTOJI_PORT:-17860}/
transcribe explicitly sends a 16 kHz mono PCM16 WAV file to the configured server.
No microphone access. Local browser recognition is available via --local open.";

enum Command {
    Status,
    Open,
    Transcribe(PathBuf),
    Help,
}

fn arguments(args: impl IntoIterator<Item = OsString>) -> Result<(bool, Command)> {
    let mut local = false;
    let mut positional = Vec::new();
    let mut flags = true;
    for arg in args {
        if flags && arg == "--local" {
            local = true;
        } else if flags && arg == "--" {
            flags = false;
        } else if flags && (arg == "-h" || arg == "--help") {
            return Ok((local, Command::Help));
        } else {
            positional.push(arg)
        }
    }
    let cmd = match positional.as_slice() {
        [cmd] if cmd == "status" => Command::Status,
        [cmd] if cmd == "open" => Command::Open,
        [cmd, file] if cmd == "transcribe" => Command::Transcribe(file.into()),
        _ => bail!("{USAGE}"),
    };
    Ok((local, cmd))
}

fn data_dir() -> Result<PathBuf> {
    let dir = |key| {
        env::var_os(key)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    };
    if let Some(path) = dir("OTOJI_HOME") {
        return Ok(path);
    }
    let data = dir("XDG_DATA_HOME")
        .or_else(|| {
            dir("HOME")
                .or_else(|| dir("USERPROFILE"))
                .map(|h| h.join(".local/share"))
        })
        .context("Set OTOJI_HOME or HOME to locate remote-url")?;
    Ok(data.join("otoji"))
}

fn dashboard(raw: &str) -> Result<Url> {
    // Reject syntaxes which a browser, URL parser and HTTP client could interpret
    // differently. Otoji dashboard prefixes consist of ordinary path segments.
    ensure!(
        raw.len() <= 4096
            && raw
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._~:/[]".contains(&b)),
        "Invalid dashboard URL"
    );
    let (scheme, rest) = raw.split_once("://").context("Expected a dashboard URL")?;
    let host = rest.split('/').next().unwrap_or_default();
    ensure!(
        !host.is_empty()
            && !host.ends_with(':')
            && !rest.contains("//")
            && !rest.split('/').any(|segment| matches!(segment, "." | "..")),
        "Invalid dashboard host or prefix"
    );
    let mut url = Url::parse(raw).context("Invalid dashboard URL")?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    ensure!(
        scheme == "https" || (scheme == "http" && loopback),
        "Use HTTPS for non-loopback servers"
    );
    ensure!(
        url.port() != Some(0) && url.has_host(),
        "Invalid dashboard address"
    );
    if !url.path().ends_with('/') {
        url.path_segments_mut()
            .map_err(|_| anyhow!("Invalid dashboard prefix"))?
            .push("");
    }
    Ok(url)
}

fn endpoint(local: bool) -> Result<Url> {
    if local {
        let port: u16 = env::var("OTOJI_PORT")
            .unwrap_or_else(|_| "17860".into())
            .parse()
            .context("Invalid OTOJI_PORT")?;
        return dashboard(&format!("http://127.0.0.1:{port}/"));
    }
    let path = data_dir()?.join("remote-url");
    let mut raw = String::new();
    File::open(&path)
        .with_context(|| format!("Cannot read {}", path.display()))?
        .take(4098)
        .read_to_string(&mut raw)?;
    ensure!(raw.len() <= 4097, "Dashboard URL too long");
    dashboard(raw.trim_end_matches(['\r', '\n']))
}

fn health(base: &Url) -> Result<Value> {
    let url = base.join("health")?;
    let response = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(10))
        .build()
        .get(url.as_str())
        .call()
        .context("Otoji health check failed")?;
    ensure!(
        response.status() == 200,
        "Unexpected health status {} (redirects disabled)",
        response.status()
    );
    let mut bytes = Vec::new();
    response.into_reader().take(65537).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 65536, "Health response too large");
    let json: Value = serde_json::from_slice(&bytes).context("Invalid health response")?;
    ensure!(json["ok"] == true, "Otoji is not ready");
    Ok(json)
}

fn packet(stamp: f64, audio: &[i16]) -> Message {
    let mut bytes = vec![0_u8; 648];
    bytes[..8].copy_from_slice(&stamp.to_le_bytes());
    for (dst, sample) in bytes[8..].chunks_exact_mut(2).zip(audio) {
        dst.copy_from_slice(&sample.to_le_bytes());
    }
    Message::Binary(bytes.into())
}

async fn segment(base: &Url, audio: &[i16]) -> Result<String> {
    let mut url = base.join("live?model=lite")?;
    url.set_scheme(if base.scheme() == "https" {
        "wss"
    } else {
        "ws"
    })
    .map_err(|_| anyhow!("Invalid WebSocket address"))?;
    let mut req = url.as_str().into_client_request()?;
    req.headers_mut()
        .insert("Origin", base.origin().ascii_serialization().parse()?);
    // One handshake, no redirect following. Do not log handshake response bodies
    // or messages, which may contain private session identifiers.
    let config = WebSocketConfig::default()
        .max_message_size(Some(1 << 20))
        .max_frame_size(Some(1 << 20));
    let (mut socket, _) = connect_async_with_config(req, Some(config), true)
        .await
        .map_err(|_| {
            anyhow!("Cannot open same-origin /live WebSocket. Check server support and access.")
        })?;
    let mut tick = interval(Duration::from_millis(20));
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut ready = false;
    let frames = audio.len().div_ceil(320);
    let mut index = 0usize;
    let mut stamp = 0.0;
    loop {
        tokio::select! {
            input=socket.next()=>{
                let message=input.context("Server closed before a final transcript")??;
                if message.is_close(){bail!("Server closed before a final transcript")}
                let Message::Text(text)=message else {continue};
                let msg:Value=serde_json::from_str(&text)?;
                match msg["type"].as_str(){
                    Some("ready") if !ready=>{
                        ensure!(msg["resources"]["model"].as_str().is_none_or(|m|m=="lite") && msg["speaker"]!=true,
                            "Server did not accept ordinary SenseVoice transcription");
                        ready=true;
                        stamp=SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as f64;
                    }
                    Some("model-error"|"error")=>bail!("Server could not prepare or run SenseVoice"),
                    Some("log") if ready && index>=frames && msg["reason"]=="no-target" && msg["done"]==true=>{
                        let result=msg["text"].as_str().context("Invalid final transcript")?;
                        let _=socket.close(None).await;
                        return Ok(result.trim().to_owned())
                    }
                    _=>{}
                }
            }
            _=tick.tick(),if ready=>{
                // Like replay-benchmark.js, seal the no-target span with 600 ms
                // silence then a 40 ms discontinuity. Keep probing for async logs.
                for _ in 0..10 {
                    if index==frames+30 {stamp+=40.0}
                    let start=(index*320).min(audio.len());
                    socket.feed(packet(stamp,&audio[start..(start+320).min(audio.len())])).await?;
                    stamp+=20.0;
                    index+=1;
                }
                socket.flush().await?;
                if index>=frames+110 {tick.reset_after(Duration::from_millis(200))}
            }
        }
    }
}

async fn transcribe(base: &Url, file: &Path) -> Result<()> {
    let reader = hound::WavReader::open(file).context("Cannot read WAV file")?;
    let spec = reader.spec();
    ensure!(
        spec.channels == 1
            && spec.sample_rate == 16000
            && spec.bits_per_sample == 16
            && spec.sample_format == hound::SampleFormat::Int,
        "Expected a mono PCM16 WAV file at 16000 Hz"
    );
    ensure!(reader.len() > 0, "Empty WAV file");
    // The service closes each unclaimed span at 30 seconds. Leave room for
    // trailing silence and use a fresh span for each bounded chunk.
    let mut samples = reader.into_samples::<i16>();
    loop {
        let audio = samples
            .by_ref()
            .take(28 * 16000)
            .collect::<Result<Vec<_>, _>>()?;
        if audio.is_empty() {
            break;
        }
        if audio.iter().all(|&x| x == 0) {
            continue;
        }
        let text = timeout(Duration::from_secs(120), segment(base, &audio))
            .await
            .context("Timed out waiting for final speech recognition")??;
        if !text.is_empty() {
            println!("{text}")
        }
    }
    Ok(())
}

fn launchers(platform: &str, wsl: bool) -> &'static [(&'static str, &'static [&'static str])] {
    match (platform, wsl) {
        ("windows", _) => &[("rundll32.exe", &["url.dll,FileProtocolHandler"])],
        ("macos", _) => &[("/usr/bin/open", &["--"])],
        ("linux", true) => &[
            ("wslview", &[]),
            ("rundll32.exe", &["url.dll,FileProtocolHandler"]),
            ("xdg-open", &[]),
        ],
        _ => &[("xdg-open", &[])],
    }
}

fn open_dashboard(url: &Url) -> Result<()> {
    let wsl = env::var_os("WSL_DISTRO_NAME").is_some() || env::var_os("WSL_INTEROP").is_some();
    for (bin, args) in launchers(env::consts::OS, wsl) {
        if std::process::Command::new(bin)
            .args(*args)
            .arg(url.as_str())
            .status()
            .is_ok_and(|status| status.success())
        {
            return Ok(());
        }
    }
    bail!("Cannot launch browser. Open {} manually.", url)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let (local, cmd) = arguments(env::args_os().skip(1))?;
    match cmd {
        Command::Help => println!("{USAGE}"),
        Command::Status => println!("{}", health(&endpoint(local)?)?),
        Command::Open => {
            let url = endpoint(local)?;
            health(&url)?;
            open_dashboard(&url)?;
        }
        Command::Transcribe(file) => {
            ensure!(!local,"The local Rust service runs speech recognition in the browser. Use otoji-connect --local open, or configure remote-url and omit --local to explicitly send a WAV file.");
            transcribe(&endpoint(false)?, &file).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn settings_and_paths() {
        for raw in [
            "http://example.org/",
            "http://127.0.0.1.example.org",
            "https://bob@host",
            "https://@host",
            "https:///a",
            "https://host/../file",
            "https://host/path?key=abc",
            "https://host/#foo",
            "https://host/\\secret",
            "ftp://localhost",
            "https://host/%2f",
            "https://host\nsecond",
            "https://host:0",
            "https://host/foo&&x",
        ] {
            assert!(dashboard(raw).is_err(), "{raw}")
        }
        for raw in [
            "http://localhost:123",
            "http://127.0.0.1",
            "http://[::1]:8000",
            "https://example.org/otoji",
        ] {
            let base = dashboard(raw).unwrap();
            assert_eq!(
                base.join("health").unwrap().as_str(),
                format!("{raw}/health")
            )
        }
        let (local, cmd) = arguments(["status".into(), "--local".into()]).unwrap();
        assert!(local && matches!(cmd, Command::Status));
        assert!(arguments(["transcribe".into()]).is_err());
        assert!(arguments(["open".into(), "https://evil.invalid".into()]).is_err());
    }

    #[test]
    fn open_uses_argv() {
        assert_eq!(launchers("macos", false)[0].0, "/usr/bin/open");
        assert_eq!(launchers("freebsd", false)[0].0, "xdg-open");
        assert_eq!(launchers("linux", false)[0].0, "xdg-open");
        assert_eq!(launchers("linux", true)[0].0, "wslview");
        assert_eq!(launchers("linux", true)[1].0, "rundll32.exe");
        assert_eq!(launchers("windows", false)[0].0, "rundll32.exe");
    }

    #[test]
    fn health_uses_prefix_and_refuses_redirects() {
        for redirect in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base =
                dashboard(&format!("http://{}/otoji/", listener.local_addr().unwrap())).unwrap();
            let server = thread::spawn(move || {
                let (mut conn, _) = listener.accept().unwrap();
                let mut line = String::new();
                let mut reader = BufReader::new(&conn);
                reader.read_line(&mut line).unwrap();
                assert_eq!(line, "GET /otoji/health HTTP/1.1\r\n");
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                }
                let status = if redirect {
                    "302 Found\r\nLocation: /unexpected"
                } else {
                    "200 OK"
                };
                write!(conn,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{{\"ok\":true}}").unwrap();
            });
            let response = health(&base);
            if redirect {
                assert!(response
                    .unwrap_err()
                    .to_string()
                    .contains("redirects disabled"))
            } else {
                assert_eq!(response.unwrap()["ok"], true)
            }
            server.join().unwrap();
        }
    }

    #[tokio::test]
    async fn loopback_wav_protocol() {
        use tokio_tungstenite::{
            accept_hdr_async,
            tungstenite::handshake::server::{Request, Response},
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let base = dashboard(&format!("{origin}/otoji")).unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = accept_hdr_async(stream, move |req: &Request, res: Response| {
                assert_eq!(req.uri().to_string(), "/otoji/live?model=lite");
                assert_eq!(req.headers()["origin"], origin);
                Ok(res)
            })
            .await
            .unwrap();
            ws.send(Message::text(
                r#"{"type":"ready","resources":{"model":"lite"}}"#,
            ))
            .await
            .unwrap();
            let mut prev = 0.0;
            for i in 0..40 {
                let msg = ws.next().await.unwrap().unwrap().into_data();
                assert_eq!(msg.len(), 648);
                let stamp = f64::from_le_bytes(msg[..8].try_into().unwrap());
                if i != 0 {
                    assert_eq!(stamp - prev, if i == 31 { 60.0 } else { 20.0 })
                }
                prev = stamp;
                if i == 0 {
                    assert_eq!(&msg[8..12], &[255, 255, 1, 0]);
                    assert!(msg[12..].iter().all(|&x| x == 0));
                } else {
                    assert!(msg[8..].iter().all(|&x| x == 0))
                }
            }
            for text in [
                r#"{"type":"log","done":false,"reason":"no-target","text":"draft"}"#,
                r#"{"type":"log","done":true,"reason":"written","text":"unrelated"}"#,
                r#"{"type":"log","done":true,"reason":"no-target","text":"final"}"#,
            ] {
                ws.send(Message::text(text)).await.unwrap();
            }
            let _ = ws.next().await;
        });
        let result = timeout(Duration::from_secs(5), segment(&base, &[-1, 1]))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result, "final");
        server.await.unwrap();
    }
}
