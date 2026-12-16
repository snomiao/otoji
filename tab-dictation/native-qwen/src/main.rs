//! One loopback-only, origin-pinned decoder. Never log or persist requests.
mod engine;
use anyhow::{ensure, Result};
use engine::Engine;
use serde_json::json;
use tiny_http::{Header, Method, Request, Response, Server};

const HOST: &str = "127.0.0.1:17869";
const LIMIT: usize = 16000 * 2 * 16;

fn one(req: &Request, key: &'static str, expected: &str) -> bool {
    let mut fields = req.headers().iter().filter(|h| h.field.equiv(key));
    fields.next().is_some_and(|h| h.value.as_str() == expected) && fields.next().is_none()
}

fn handle(mut req: Request, origin: &str, engine: &mut Engine) -> std::io::Result<()> {
    if !one(&req, "Host", HOST) || !one(&req, "Origin", origin) {
        return req.respond(Response::empty(403));
    }
    let reply = |status, body: String| {
        let mut res = Response::from_string(body).with_status_code(status);
        for (key, value) in [
            ("Content-Type", "application/json"),
            ("Cache-Control", "no-store"),
            ("Access-Control-Allow-Origin", origin),
            ("Access-Control-Allow-Private-Network", "true"),
            ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
            ("Access-Control-Allow-Headers", "Content-Type"),
        ] {
            res.add_header(Header::from_bytes(key, value).unwrap());
        }
        res
    };
    let result = match (req.method(), req.url()) {
        (&Method::Options, "/health" | "/prepare" | "/decode") => reply(204, String::new()),
        (&Method::Get, "/health") => reply(
            200,
            json!({"ok":true,"prepare":true,"model":"Qwen3-ASR 0.6B","gpu":"Metal","service":"otoji-native"})
                .to_string(),
        ),
        (&Method::Post, "/prepare")
            if one(&req, "Content-Type", "application/octet-stream")
                && req.body_length() == Some(0) =>
        {
            match engine.prepare() {
                Ok(()) => reply(200, json!({"ok":true}).to_string()),
                Err(_) => reply(500, "{}".into()),
            }
        }
        (&Method::Post, "/decode") if one(&req, "Content-Type", "application/octet-stream") => {
            let length = req.body_length().unwrap_or(0);
            if !(2..=LIMIT).contains(&length) || length % 2 != 0 {
                reply(400, "{}".into())
            } else {
                let mut bytes = vec![0; length];
                req.as_reader().read_exact(&mut bytes)?;
                let mut pcm: Vec<i16> = bytes
                    .chunks_exact(2)
                    .map(|b| i16::from_le_bytes([b[0], b[1]]))
                    .collect();
                bytes.fill(0);
                let decoded = engine.decode(&pcm);
                pcm.fill(0);
                match decoded {
                    Ok(text) => reply(200, json!({"text":text}).to_string()),
                    Err(_) => reply(500, "{}".into()),
                }
            }
        }
        _ => reply(404, "{}".into()),
    };
    req.respond(result)
}

fn main() -> Result<()> {
    ensure!(
        cfg!(all(target_os = "macos", target_arch = "aarch64")),
        "Apple Silicon required"
    );
    let mut args = std::env::args_os().skip(1);
    let model = args
        .next()
        .ok_or_else(|| anyhow::anyhow!("expected model path and HTTPS origin"))?;
    let origin = args
        .next()
        .and_then(|v| v.into_string().ok())
        .unwrap_or_default();
    ensure!(
        origin.starts_with("https://")
            && origin.len() > 8
            && origin[8..]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-:".contains(&b))
            && args.next().is_none(),
        "provide one trusted HTTPS origin without a path"
    );
    let server = Server::http(HOST).map_err(|e| anyhow::anyhow!("{e}"))?;
    let mut engine = Engine::load(std::path::Path::new(&model))?;
    for req in server.incoming_requests() {
        let _ = handle(req, &origin, &mut engine);
    }
    Ok(())
}
