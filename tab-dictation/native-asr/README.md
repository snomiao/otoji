# Local Metal speech recognition

The Rust service uses whisper-rs with the whisper.cpp Metal backend and
multilingual Whisper Small Q5_1. It accepts 16 kHz signed mono PCM on
IPv4 loopback port 17866. There is no cloud fallback. Only one configured
HTTPS origin may connect. Treat every page and script on that origin as
trusted. Origin checks do not authenticate local processes.

On Apple Silicon macOS, install Rust, Xcode Command Line Tools and CMake.
From this directory run the following with your dashboard origin.

    sh install-macos.sh https://voice.example.org

The installer checks the model SHA-256, compiles the service, and installs
a login agent for the current user. Wait for the first Metal compilation.
To verify the backend, look for `using Metal backend` in
`~/.local/share/otoji/native.log`. The health endpoint identifies the
configured backend. It does not measure GPU usage.

In the dashboard open **语音识别 → 本机 Otoji App → 连接**. Select
**连接本机 App** and grant the local network permission if prompted.
Select **Whisper Small** in the **本机 App** column as the only ASR path
to keep recognition on this Mac. Other features such as remote polishing
have their own settings. Hosts with a Content Security Policy must include
`http://127.0.0.1:17866` in the dashboard's connect-src directive.

Stop the agent before replacing it or changing the trusted origin.

    launchctl bootout gui/$(id -u)/org.otoji.native-asr

To start it again without reinstalling, use the installed plist.

    launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/org.otoji.native-asr.plist

To disable startup permanently after stopping, remove only the
`org.otoji.native-asr.plist` file in your user LaunchAgents directory.
