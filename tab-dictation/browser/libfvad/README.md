# WebRTC VAD

The file libfvad.wasm is the unmodified dist/libfvad.wasm from
[@ozymandiasthegreat/vad 2.0.7](https://registry.npmjs.org/@ozymandiasthegreat/vad/-/vad-2.0.7.tgz).
Only that binary and its original notices are vendored. We use the
[upstream](https://github.com/OzymandiasTheGreat/libfvad-wasm) BSD 3-clause
LICENSE from the tarball for libfvad, despite the npm metadata listing MIT.
The web build embeds LICENSE and PATENTS with the binary.

- npm integrity: sha512-a7MCJ/8ohhyjDFBAktVJsEA9tUwB7Le2+SpKrZp0sFhKyvdFyxZDI6G0PZHCxlFChHvyH+yK7PpKEdov7wEH8g==
- WASM size: 15,331 bytes
- WASM SHA-256: 3fadafc9c5c1c3117d0178ae631484c6dabc72e0f8742b95c370cd39f46cf171

The WebRTC engine takes 20 ms of 16 kHz PCM at a time. It returns a binary
voice flag.
