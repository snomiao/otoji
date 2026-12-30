//! Small loopback host for the browser decoder. No microphone, proxy or filesystem browsing.
use std::{
    env, fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};
use tiny_http::{Header, Method, Request, Response, Server};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const ASSETS: &str = include_str!("../assets.txt");
const HEALTH: &str = r#"{"ok":true,"service":"otoji-server","model":"browser"}"#;

fn home() -> Result<PathBuf> {
    if let Some(dir) = env::var_os("OTOJI_HOME") {
        return Ok(dir.into());
    }
    let root = match env::var_os("XDG_DATA_HOME") {
        Some(dir) => dir.into(),
        None => PathBuf::from(env::var_os("HOME").ok_or("HOME is unset")?).join(".local/share"),
    };
    Ok(root.join("otoji"))
}

fn asset(url: &str) -> Option<&str> {
    let path = url.split('?').next()?;
    let name = match path {
        "/" | "/dictation/" | "/index.html" => "index.html",
        _ => path
            .strip_prefix("/dictation/")
            .or_else(|| path.strip_prefix('/'))?,
    };
    ASSETS.lines().find(|file| *file == name)
}
fn mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "wasm" => "application/wasm",
        "css" => "text/css; charset=utf-8",
        "png" => "image/png",
        "webmanifest" => "application/manifest+json",
        _ => "application/octet-stream",
    }
}
fn serve(req: Request, site: &Path, host: &str) -> Result<()> {
    if !matches!(req.method(), Method::Get | Method::Head)
        || !req
            .headers()
            .iter()
            .any(|h| h.field.equiv("Host") && h.value.as_str() == host)
    {
        req.respond(Response::empty(403))?;
        return Ok(());
    }
    let path = req.url();
    let (kind, data) = if path == "/health" {
        ("application/json", HEALTH.as_bytes().to_vec())
    } else if let Some(name) = asset(path) {
        let file = site.join(name);
        let bytes = if name == "tab-dictation.user.js" {
            let src = fs::read_to_string(file)?;
            let hub = "const HUB = 'https://otoji.org/dictation'";
            if !src.contains(hub) {
                req.respond(Response::empty(503))?;
                return Ok(());
            }
            src.replace(hub, &format!("const HUB = 'http://{host}/dictation'"))
                .into_bytes()
        } else {
            fs::read(file)?
        };
        (mime(name), bytes)
    } else {
        req.respond(Response::empty(404))?;
        return Ok(());
    };
    let mut response = Response::from_data(data);
    for (k, v) in [
        ("Content-Type", kind),
        ("Cache-Control", "no-cache"),
        ("X-Frame-Options", "DENY"),
        ("X-Content-Type-Options", "nosniff"),
        ("Cross-Origin-Resource-Policy", "same-origin"),
        ("Referrer-Policy", "no-referrer"),
    ] {
        response.add_header(Header::from_bytes(k, v).unwrap());
    }
    req.respond(response)?;
    Ok(())
}
fn status(addr: SocketAddr) -> Result<()> {
    let timeout = Duration::from_secs(2);
    let mut s = TcpStream::connect_timeout(&addr, timeout)?;
    s.set_read_timeout(Some(timeout))?;
    write!(
        s,
        "GET /health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
    )?;
    let mut msg = String::new();
    s.take(4096).read_to_string(&mut msg)?;
    if !msg.starts_with("HTTP/1.1 200 ") || !msg.ends_with(HEALTH) {
        return Err("Not an Otoji server".into());
    }
    println!("Otoji http://{addr}/");
    Ok(())
}
fn main() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let cmd = args.next().unwrap_or_else(|| "run".into());
    let root = home()?;
    if cmd == "publish" {
        let from = PathBuf::from(args.next().ok_or("missing release link")?);
        let to = PathBuf::from(args.next().ok_or("missing destination")?);
        let dest = fs::read_link(&from)?;
        let rev = dest
            .strip_prefix("releases")?
            .to_str()
            .ok_or("bad revision")?;
        if rev.len() != 40
            || !rev.bytes().all(|b| b.is_ascii_hexdigit())
            || to != root.join("current")
            || from.parent().and_then(Path::parent) != Some(root.as_path())
            || (to.exists() && !to.is_symlink())
            || !root.join(dest).join("complete").is_file()
        {
            return Err("Invalid installation layout".into());
        }
        fs::rename(from, to)?;
        return Ok(());
    }
    let port = env::var("OTOJI_PORT")
        .unwrap_or_else(|_| "17860".into())
        .parse::<u16>()?;
    if port == 0 {
        return Err("Invalid port".into());
    }
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    if cmd == "status" {
        return status(addr);
    }
    if cmd != "run" {
        return Err("Usage: otoji-server [run|status]".into());
    }
    let site = root.join("site");
    if !site.join("index.html").is_file() {
        return Err("Dashboard missing; run setup.sh".into());
    }
    let server = Server::http(addr)?;
    println!("Otoji local dashboard http://{addr}/ (browser inference)");
    for req in server.incoming_requests() {
        if let Err(e) = serve(req, &site, &addr.to_string()) {
            eprintln!("Asset request failed: {e}")
        }
    }
    Ok(())
}
#[test]
fn only_bundled_paths() {
    assert_eq!(asset("/dictation/worker.js?mode=vad"), Some("worker.js"));
    assert_eq!(asset("/"), Some("index.html"));
    for path in [
        "/../remote-url",
        "/dictation/../setup.sh",
        "/remote-url",
        "/%2e%2e/bin",
    ] {
        assert_eq!(asset(path), None)
    }
}
