# Private Rust dictation gateway

Run this optional gateway on the ASR machine to serve the dev dashboard directly
from the checkout. It listens only on IPv4 loopback. The existing Python service
continues to own microphone sessions, ASR, voiceprints, script generation and
the dev revision feed. A worker restart still interrupts recognition.

From the tab-dictation directory, start the ASR service once with a private
public URL such as https://voice.example.test/dictation-dev and port 17861,
then run the following command.

    cargo run --locked --manifest-path gateway/Cargo.toml -- voice.example.test 17865 17861 /dictation-dev .

Arguments are external DNS host, gateway port, ASR port, upstream prefix and
checkout path. This gateway serves the development UI and assumes a dev
upstream. Put the gateway behind an access-controlled HTTPS proxy that retains
Host, Origin, the path prefix, WebSocket upgrades and X-TD headers. Do not log
request headers or WebSocket data. Multiple unrelated users should have separate
trusted environments. A browser session key grants access to that session.

Route /dictation to http://127.0.0.1:17865/dictation and use the same upstream
for /otoji if both URLs must share the same userscript base. Forwarding /otoji
unchanged also works for installations using only /otoji. Leave other routes
alone. When migrating an active listener keep its existing sockets open until
clients disconnect. The /health endpoint reports the upstream state and the
X-Otoji-Gateway response header identifies the Rust entry.

Run the gateway checks with the following commands.

    cargo test --locked --manifest-path gateway/Cargo.toml
    cargo clippy --locked --manifest-path gateway/Cargo.toml --all-targets -- -D warnings
