Adapted from [qwen3-asr 0.2.2](https://crates.io/crates/qwen3-asr/0.2.2) under the included MIT license.
The SHA-256 of the source crate is `1f9ea3e78524f8b7768f70b4b659dc2b2b69978c75b5d7575ac1afd586a8ae7b`.

The library sources and manifest are included for reproducible offline builds.
The CLI, examples and published package metadata are omitted. Otoji changes
are in `inference.rs` (per-shard mapped loading and quantization), `decoder.rs`
(projection lookup) and `linear.rs` (Candle Metal Q4 matrix multiplication).
The `q4` feature is opt-in. No model weights are redistributed.
