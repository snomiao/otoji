//! Loopback-only entry for a private HTTPS reverse proxy. No request logging:
//! the path, script headers and stream may contain private dictation data.
mod assets;
use http_body_util::{BodyExt, Empty, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    client::conn::http1 as client,
    header::{CONNECTION, CONTENT_LENGTH, HOST, ORIGIN, TRANSFER_ENCODING, UPGRADE},
    server::conn::http1,
    service::service_fn,
    Method, Request, Response, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{convert::Infallible, net::Ipv4Addr, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::timeout,
};

type Reply = Response<Full<Bytes>>;
type Error = Box<dyn std::error::Error + Send + Sync>;

struct Config {
    root: PathBuf,
    host: String,
    origin: String,
    port: u16,
    upstream: u16,
    prefix: String,
}
impl Config {
    // Keep the trusted destination independent of all client input.
    fn parse(args: &[String]) -> Result<Self, Error> {
        let [host, port, upstream, prefix, root] = args else {
            return Err(
                "usage: otoji-dictation-gateway HOST PORT ASR_PORT /UPSTREAM_PREFIX ROOT".into(),
            );
        };
        if host.is_empty()
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            || !prefix.starts_with('/')
            || prefix.len() < 2
            || !prefix[1..]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        {
            return Err("invalid external host or service prefix".into());
        }
        let root = PathBuf::from(root).canonicalize()?;
        if !root.join("public/index.html").is_file() || !root.join("client.user.js").is_file() {
            return Err("expected a tab-dictation checkout".into());
        }
        let port = port.parse()?;
        let upstream = upstream.parse()?;
        if port == upstream || port == 0 || upstream == 0 {
            return Err("expected two distinct nonzero ports".into());
        }
        Ok(Self {
            root,
            host: host.clone(),
            origin: format!("https://{host}"),
            port,
            upstream,
            prefix: prefix.clone(),
        })
    }
}
fn empty(code: u16) -> Reply {
    Response::builder()
        .status(code)
        .header("cache-control", "no-store")
        .body(Full::default())
        .unwrap()
}
fn route(path: &str) -> Option<(&str, &str)> {
    for prefix in ["/otoji", "/dictation"] {
        if let Some(suffix) = path.strip_prefix(prefix) {
            if suffix.is_empty() || suffix.starts_with('/') {
                return Some((prefix, suffix));
            }
        }
    }
    None
}
fn dynamic(path: &str) -> bool {
    matches!(
        path,
        "/live"
            | "/__hot"
            | "/tick"
            | "/release"
            | "/stop"
            | "/health"
            | "/local-models"
            | "/tab-dictation.user.js"
            | "/tab-dictation.dev.user.js"
            | "/__vite-plugin-monkey.install.user.js"
    )
}
async fn handle(
    mut req: Request<Incoming>,
    cfg: &Config,
    lease: Arc<tokio::sync::OwnedSemaphorePermit>,
) -> Result<Reply, Error> {
    let headers = req.headers();
    if req.method() != Method::GET
        || req.uri().authority().is_some()
        || headers.get_all(HOST).iter().count() != 1
        || headers.get(HOST).is_none_or(|v| v != cfg.host.as_str())
        || headers.contains_key(TRANSFER_ENCODING)
        || headers.get(CONTENT_LENGTH).is_some_and(|v| v != "0")
    {
        return Ok(empty(403));
    }
    let Some((prefix, path)) = route(req.uri().path()) else {
        return Ok(empty(404));
    };
    if path.is_empty() {
        return Ok(Response::builder()
            .status(308)
            .header("location", format!("{prefix}/"))
            .body(Full::default())?);
    }
    let ws = matches!(path, "/live" | "/__hot");
    if ws {
        if headers.get_all(ORIGIN).iter().count() != 1
            || headers.get(ORIGIN).is_none_or(|v| v != cfg.origin.as_str())
            || !headers
                .get(UPGRADE)
                .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"))
            || !headers
                .get(CONNECTION)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|s| {
                    s.split(',')
                        .any(|v| v.trim().eq_ignore_ascii_case("upgrade"))
                })
        {
            return Ok(empty(403));
        }
    } else if headers.contains_key(UPGRADE) {
        return Ok(empty(403));
    }
    if !dynamic(path) {
        return Ok(assets::serve(&cfg.root, &cfg.host, path)
            .await
            .unwrap_or_else(|| empty(404)));
    }
    let script = path.ends_with(".user.js");
    let query = req
        .uri()
        .query()
        .map(|s| format!("?{s}"))
        .unwrap_or_default();
    let mut out = Request::get(format!("{}{path}{query}", cfg.prefix)).header(HOST, &cfg.host);
    for (name, value) in headers {
        let key = name.as_str();
        if key.starts_with("x-td-") || key == "origin" || (ws && key.starts_with("sec-websocket-"))
        {
            out = out.header(name, value);
        }
    }
    if ws {
        out = out
            .header(CONNECTION, "Upgrade")
            .header(UPGRADE, "websocket")
    }
    let socket = TcpStream::connect((Ipv4Addr::LOCALHOST, cfg.upstream)).await?;
    socket.set_nodelay(true)?;
    let (mut sender, connection) = client::handshake(TokioIo::new(socket)).await?;
    tokio::spawn(async move {
        let _ = connection.with_upgrades().await;
    });
    let mut response = sender
        .send_request(out.body(Empty::<Bytes>::new())?)
        .await?;
    if response.status() == StatusCode::SWITCHING_PROTOCOLS {
        if !ws {
            return Ok(empty(502));
        }
        let downstream = hyper::upgrade::on(&mut req);
        let upstream = hyper::upgrade::on(&mut response);
        tokio::spawn(async move {
            let _lease = lease;
            if let Ok(Ok((a, b))) = timeout(Duration::from_secs(10), async {
                tokio::try_join!(downstream, upstream)
            })
            .await
            {
                let _ =
                    tokio::io::copy_bidirectional(&mut TokioIo::new(a), &mut TokioIo::new(b)).await;
            }
        });
        return Ok(response.map(|_| Full::default()));
    }
    let (mut parts, body) = response.into_parts();
    let mut data = Limited::new(body, 8 * 1024 * 1024)
        .collect()
        .await?
        .to_bytes();
    if script && parts.status == StatusCode::OK {
        let source = std::str::from_utf8(&data)?;
        data = Bytes::from(source.replace(
            &format!("{}{}", cfg.origin, cfg.prefix),
            &format!("{}{prefix}", cfg.origin),
        ));
    }
    for header in [CONNECTION, TRANSFER_ENCODING, CONTENT_LENGTH] {
        parts.headers.remove(header);
    }
    Ok(Response::from_parts(parts, Full::new(data)))
}
#[tokio::main(worker_threads = 2)]
async fn main() -> Result<(), Error> {
    let config = Arc::new(Config::parse(
        &std::env::args().skip(1).collect::<Vec<_>>(),
    )?);
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, config.port)).await?;
    let limit = Arc::new(Semaphore::new(256));
    println!("Otoji private gateway ready on {}", listener.local_addr()?);
    loop {
        let permit = Arc::new(limit.clone().acquire_owned().await?);
        let (socket, _) = listener.accept().await?;
        let config = config.clone();
        tokio::spawn(async move {
            let service = service_fn(move |req| {
                let cfg = config.clone();
                let lease = permit.clone();
                async move {
                    let result = timeout(Duration::from_secs(20), handle(req, &cfg, lease)).await;
                    let mut reply = match result {
                        Ok(Ok(r)) => r,
                        Ok(Err(_)) => empty(502),
                        Err(_) => empty(504),
                    };
                    reply
                        .headers_mut()
                        .insert("x-otoji-gateway", "rust".parse().unwrap());
                    Ok::<_, Infallible>(reply)
                }
            });
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(10))
                .serve_connection(TokioIo::new(socket), service)
                .with_upgrades()
                .await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_prefixes() {
        assert_eq!(route("/otoji/health"), Some(("/otoji", "/health")));
        assert_eq!(route("/dictation"), Some(("/dictation", "")));
        for p in ["/dictation-dev/live", "/otoji2/", "/", "/other/health"] {
            assert_eq!(route(p), None)
        }
        for p in [
            "/../server.py",
            "//live",
            "/private",
            "/a.user.js",
            "/health/x",
        ] {
            assert!(!dynamic(p))
        }
    }
}
