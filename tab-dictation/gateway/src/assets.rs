//! Live development assets only. The gateway validates the Host and strips the
//! configured prefix before dispatch. User scripts and session APIs stay upstream.
use http_body_util::Full;
use hyper::{body::Bytes, Response};
use std::{path::Path, time::UNIX_EPOCH};
use tokio::fs;

fn asset(path: &str) -> Option<(&str, &'static str)> {
    let mime = match path {
        "/" => return Some(("index.html", "text/html; charset=utf-8")),
        "/latency.js" | "/locations.js" | "/identity.js" | "/app.js" | "/meter.js"
        | "/polish.js" | "/reading.js" | "/screen.js" | "/install.js" => {
            "text/javascript; charset=utf-8"
        }
        "/reading.css" | "/screen.css" | "/style.css" => "text/css; charset=utf-8",
        "/manifest.webmanifest" => "application/manifest+json; charset=utf-8",
        "/icon-192.png" | "/icon-512.png" => "image/png",
        _ => return None,
    };
    Some((&path[1..], mime))
}

// Canonicalize both the public directory and its direct children. In
// particular, a junction named public must not expose an unrelated tree.
async fn read_asset(root: &Path, name: &str, remote: bool) -> Option<Vec<u8>> {
    let root = fs::canonicalize(root).await.ok()?;
    let public = fs::canonicalize(root.join("public")).await.ok()?;
    if public != root.join("public") {
        return None;
    }
    let file = public.join(name);
    if !fs::symlink_metadata(&file).await.ok()?.is_file()
        || fs::canonicalize(&file).await.ok()? != file
    {
        return None;
    }
    let bytes = fs::read(&file).await.ok()?;
    if name != "index.html" {
        return Some(bytes);
    }

    let client = root.join("client.user.js");
    if !fs::symlink_metadata(&client).await.ok()?.is_file() {
        return None;
    }
    let source = fs::read_to_string(client).await.ok()?;
    let version = source.lines().find_map(|line| {
        let value = line.strip_prefix("// @version")?.trim();
        (!value.is_empty() && value.bytes().all(|b| b.is_ascii_digit() || b == b'.'))
            .then_some(value)
    })?;
    let mut updated = fs::metadata(file).await.ok()?.modified().ok()?;
    for (dir, extra) in [(&root, "py"), (&public, "css")] {
        let mut entries = fs::read_dir(dir).await.ok()?;
        while let Some(entry) = entries.next_entry().await.ok()? {
            let path = entry.path();
            let ext = path.extension().and_then(|s| s.to_str());
            if (ext == Some("js") || ext == Some(extra)) && entry.file_type().await.ok()?.is_file()
            {
                if let Ok(meta) = entry.metadata().await {
                    updated = updated.max(meta.modified().ok()?);
                }
            }
        }
    }
    let ms = updated.duration_since(UNIX_EPOCH).ok()?.as_millis();
    let remote = if remote { "data-remote=\"true\" " } else { "" };
    let prefix = format!(
        "<html {remote}data-dev=\"true\" data-version=\"{version}\" data-updated-at=\"{ms}\" "
    );
    let mut html = String::from_utf8(bytes)
        .ok()?
        .replacen("<html ", &prefix, 1);
    if !fs::metadata(root.join("dist/tab-dictation.dev.user.js"))
        .await
        .is_ok_and(|m| m.is_file())
    {
        html = html.replace("id=\"dev\"", "id=\"dev\" hidden");
    }
    Some(html.into_bytes())
}

pub async fn serve(root: &Path, host: &str, path: &str) -> Option<Response<Full<Bytes>>> {
    let (name, mime) = asset(path)?;
    // An authority cannot append additional CSP sources or directives.
    let authority = host.parse::<hyper::http::uri::Authority>().ok()?;
    if host.contains('@')
        || !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-:[]".contains(&c))
    {
        return None;
    }
    let remote = !matches!(authority.host(), "127.0.0.1" | "localhost" | "[::1]");
    let ws = if remote { "wss" } else { "ws" };
    let csp = format!(
        "default-src 'none'; manifest-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; \
         worker-src 'self'; connect-src 'self' {ws}://{host} https://*.workers.dev; \
         frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    // Missing or unsafe allowlisted assets must never fall through to the proxy.
    let (status, kind, body) = match read_asset(root, name, remote).await {
        Some(bytes) => (200, mime, Bytes::from(bytes)),
        None => (
            404,
            "application/json; charset=utf-8",
            Bytes::from_static(br#"{"error":"missing asset"}"#),
        ),
    };
    Response::builder()
        .status(status)
        .header("Content-Type", kind)
        .header("Content-Length", body.len())
        .header("Connection", "close")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .header("Referrer-Policy", "no-referrer")
        .header("Cross-Origin-Opener-Policy", "same-origin")
        .header("X-Frame-Options", "DENY")
        .header(
            "Permissions-Policy",
            "microphone=(self), camera=(), geolocation=()",
        )
        .header("Content-Security-Policy", csp)
        .body(Full::new(body))
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    #[test]
    fn exact_public_paths_only() {
        for path in [
            "/live",
            "/health",
            "/__hot",
            "/local-models",
            "/tab-dictation.user.js",
            "/tab-dictation.dev.user.js",
            "/__vite-plugin-monkey.install.user.js",
            "/../client.user.js",
            "/%2e%2e/app.js",
            "//app.js",
            "/index.html",
            "/app.js:secret",
        ] {
            assert!(asset(path).is_none(), "{path}");
        }
        assert_eq!(asset("/icon-192.png").unwrap().1, "image/png");
    }

    #[tokio::test]
    async fn dev_html_and_live_updates() {
        let root = std::env::temp_dir().join(format!(
            "otoji-assets-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let public = root.join("public");
        fs::create_dir_all(&public).await.unwrap();
        fs::write(root.join("client.user.js"), "// @version 1.23.4\n")
            .await
            .unwrap();
        fs::write(
            public.join("index.html"),
            "<html lang=\"zh\"><a id=\"dev\">",
        )
        .await
        .unwrap();
        let reply = serve(&root, "jr.example.test", "/").await.unwrap();
        assert_eq!(reply.status(), 200);
        assert_eq!(reply.headers()["cache-control"], "no-store");
        assert!(reply.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("wss://jr.example.test "));
        let data = reply.into_body().collect().await.unwrap().to_bytes();
        let html = std::str::from_utf8(&data).unwrap();
        assert!(html.contains(
            "data-remote=\"true\" data-dev=\"true\" data-version=\"1.23.4\" data-updated-at=\""
        ));
        assert!(html.contains("id=\"dev\" hidden"));
        for text in ["first", "second"] {
            fs::write(public.join("app.js"), text).await.unwrap();
            let reply = serve(&root, "127.0.0.1:17864", "/app.js").await.unwrap();
            assert!(reply.headers()["content-security-policy"]
                .to_str()
                .unwrap()
                .contains("ws://127.0.0.1:17864 "));
            assert_eq!(reply.into_body().collect().await.unwrap().to_bytes(), text);
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("client.user.js"), public.join("install.js"))
                .unwrap();
            assert_eq!(
                serve(&root, "jr.example.test", "/install.js")
                    .await
                    .unwrap()
                    .status(),
                404
            );
            fs::remove_file(public.join("install.js")).await.unwrap();
        }
        for name in ["app.js", "index.html"] {
            fs::remove_file(public.join(name)).await.unwrap();
        }
        fs::remove_file(root.join("client.user.js")).await.unwrap();
        fs::remove_dir(public).await.unwrap();
        fs::remove_dir(root).await.unwrap();
    }
}
