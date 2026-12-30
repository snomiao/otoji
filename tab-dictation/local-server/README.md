# Local Otoji dashboard and remote connector

On macOS, Linux, WSL or another Unix with Bash 3.2+, install a current Rust toolchain with Cargo, a C compiler and linker, curl and tar. On macOS the Command Line Tools supply the compiler. On WSL run the installer inside your Linux distribution.

From the tab-dictation directory, set the HTTPS URL of your trusted Otoji instance. A privately hosted setup script can supply that default.

```bash
export OTOJI_REMOTE=https://voice.example.org/otoji/
bash setup.sh --dry-run
bash setup.sh
```

The installer downloads a pinned Otoji source release, compiles two Rust programs using locked dependencies and downloads the published browser runtime from otoji.org. It uses no Python, sudo or login agent. Use `--no-start` to install without starting the server or contacting the configured service.

Open http://127.0.0.1:17860/ on the machine running the installer. In WSL the same address normally works in the Windows browser with localhost forwarding. The server listens only on IPv4 loopback. Recognition runs in the browser and model downloads occur on demand. The service does not implement a native ASR endpoint or desktop keyboard injection.

```bash
home=${OTOJI_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/otoji}
"$home/bin/otoji-server" status
"$home/bin/otoji-connect" --local open
"$home/bin/otoji-connect" status
"$home/bin/otoji-connect" open
```

Only run `"$home/bin/otoji-connect" transcribe file.wav` if you intend to send the file to the configured remote service. It accepts mono 16 kHz signed PCM16 WAV. The client sends up to 28 seconds per segment, which may split a word. It does not capture your microphone.

Set `OTOJI_PORT` to change the default port. Use the same environment for later commands. To change the remote URL, edit `$home/remote-url`. Running setup again preserves it. After a reboot run `"$home/bin/otoji-server" run` or repeat setup. Check `$home/server.log` for startup errors. To stop a background server verify that the PID recorded in `$home/server.pid` still belongs to otoji-server before terminating it.
