//! One loopback-only, origin-pinned decoder. Never log or persist requests.
mod engine;
use anyhow::{ensure, Context, Result};
use engine::Engine;
use serde_json::json;
use tiny_http::{Header, Method, Request, Response, Server};

#[derive(Clone, Copy)]
struct Route {
    host: &'static str,
    name: &'static str,
}

fn route(dir: &std::path::Path) -> Result<Route> {
    let config: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("config.json"))?)?;
    let width = config["thinker_config"]["text_config"]["hidden_size"].as_u64();
    match (cfg!(feature = "q4"), width) {
        (false, Some(1024)) => Ok(Route {
            host: "127.0.0.1:17869",
            name: "Qwen3-ASR 0.6B",
        }),
        (true, Some(1024)) => Ok(Route {
            host: "127.0.0.1:17870",
            name: "Qwen3-ASR 0.6B Q4",
        }),
        (true, Some(2048)) => Ok(Route {
            host: "127.0.0.1:17871",
            name: "Qwen3-ASR 1.7B Q4",
        }),
        _ => anyhow::bail!("unsupported Qwen ASR model for this build"),
    }
}
const LIMIT: usize = 16000 * 2 * 16;

fn one(req: &Request, key: &'static str, expected: &str) -> bool {
    let mut fields = req.headers().iter().filter(|h| h.field.equiv(key));
    fields.next().is_some_and(|h| h.value.as_str() == expected) && fields.next().is_none()
}

struct Decoder {
    dir: std::path::PathBuf,
    engine: Option<Engine>,
    last: std::time::Instant,
}

impl Decoder {
    fn get(&mut self) -> Result<&mut Engine> {
        if self.engine.is_none() {
            self.engine = Some(Engine::load(&self.dir)?);
        }
        self.last = std::time::Instant::now();
        self.engine.as_mut().context("decoder not loaded")
    }
}

fn handle(
    mut req: Request,
    origin: &str,
    route: Route,
    engine: &mut Decoder,
) -> std::io::Result<()> {
    if !one(&req, "Host", route.host) || !one(&req, "Origin", origin) {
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
            json!({"ok":true,"prepare":true,"loaded":engine.engine.is_some(),"model":route.name,"gpu":"Metal","service":"otoji-native"})
                .to_string(),
        ),
        (&Method::Post, "/prepare")
            if one(&req, "Content-Type", "application/octet-stream")
                && req.body_length() == Some(0) =>
        {
            match engine.get().and_then(Engine::prepare) {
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
                let decoded = engine.get().and_then(|e| e.decode(&pcm));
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
    let route = route(std::path::Path::new(&model))?;
    let server = Server::http(route.host).map_err(|e| anyhow::anyhow!("{e}"))?;
    let mut engine = Decoder {
        dir: model.into(),
        engine: None,
        last: std::time::Instant::now(),
    };
    if !cfg!(feature = "q4") {
        engine.get()?;
    }
    loop {
        if let Some(req) = server.recv_timeout(std::time::Duration::from_secs(10))? {
            let _ = handle(req, &origin, route, &mut engine);
        }
        if cfg!(feature = "q4") && engine.last.elapsed().as_secs() >= 120 {
            engine.engine = None;
        }
    }
}
