use anyhow::{Context, Result};
use candle_core::Device;
use qwen3_asr::{AsrInference, StreamingOptions, StreamingState, TranscribeOptions};
use serde_json::{json, Value};
use std::{fs, path::Path};

pub struct Engine(AsrInference, Option<std::time::Instant>);

impl Engine {
    pub fn load(path: &Path) -> Result<Self> {
        let device = Device::new_metal(0).context("Metal device required")?;
        prepare_tokenizer(path)?;
        Ok(Self(AsrInference::load(path, device)?, None))
    }

    // Exercise encoder, prefill and token generation without microphone audio.
    // Probing /health must never wake the GPU.
    pub fn prepare(&mut self) -> Result<()> {
        if self.1.is_some_and(|at| at.elapsed().as_secs() < 30) {
            return Ok(());
        }
        let options = TranscribeOptions::default().with_max_new_tokens(3);
        self.0.transcribe_samples(&vec![0f32; 16000], options)?;
        self.1 = Some(std::time::Instant::now());
        Ok(())
    }

    pub fn decode(&mut self, samples: &[i16]) -> Result<String> {
        if samples.iter().all(|&s| s == 0) {
            return Ok(String::new());
        }
        let mut audio: Vec<f32> = samples.iter().map(|&s| f32::from(s) / 32768.).collect();
        // A partial final frame must still contain enough samples for the FFT.
        audio.resize(audio.len().max(1600), 0.);
        let options = TranscribeOptions::default().with_max_new_tokens(192);
        let result = self.0.transcribe_samples(&audio, options);
        audio.fill(0.);
        let result = result?;
        self.1 = Some(std::time::Instant::now());
        Ok(result.text.trim().to_owned())
    }
}

/// One incremental utterance. `fed` counts samples so a short final can be
/// padded for the FFT exactly like `/decode`.
pub struct Stream {
    state: StreamingState,
    fed: usize,
}

impl crate::sessions::Streamer for Engine {
    type State = Stream;

    // Automatic language, 1 s chunks, the same final token budget as /decode.
    fn open(&mut self) -> Result<Stream, ()> {
        let options = StreamingOptions::default()
            .with_chunk_size_sec(1.0)
            // Auto language can switch script between drafts. Conditioning on
            // prior text then prepending it duplicates speech. Keep incremental
            // audio encoding, but regenerate each hypothesis from its audio.
            .with_unfixed_chunk_num(usize::MAX)
            .with_max_new_tokens_streaming(192)
            .with_max_new_tokens_final(192);
        Ok(Stream {
            state: self.0.init_streaming(options),
            fed: 0,
        })
    }

    fn feed(&mut self, s: &mut Stream, audio: &[f32]) -> Result<Option<String>, ()> {
        s.fed += audio.len();
        let result = self.0.feed_audio(&mut s.state, audio).map_err(|_| ())?;
        Ok(result.map(|r| r.text))
    }

    fn finish(&mut self, s: &mut Stream) -> Result<String, ()> {
        if s.fed < 1600 {
            let pad = vec![0f32; 1600 - s.fed];
            self.0.feed_audio(&mut s.state, &pad).map_err(|_| ())?;
        }
        let result = self.0.finish_streaming(&mut s.state).map_err(|_| ())?;
        self.1 = Some(std::time::Instant::now());
        Ok(result.text)
    }

    fn wipe(&mut self, s: &mut Stream) {
        s.state.wipe();
    }
}

// The pinned Qwen release provides the BPE components separately. In auto-language
// mode the prompt is composed of token IDs, so only byte decoding is required.
fn prepare_tokenizer(dir: &Path) -> Result<()> {
    let path = dir.join("tokenizer.json");
    if path.exists() {
        return Ok(());
    }
    let read =
        |file: &str| -> Result<Value> { Ok(serde_json::from_slice(&fs::read(dir.join(file))?)?) };
    let config = read("tokenizer_config.json")?;
    let mut tokens = Vec::new();
    for (id, token) in config["added_tokens_decoder"]
        .as_object()
        .context("missing added tokens")?
    {
        let mut item = token.clone();
        item["id"] = json!(id.parse::<u32>()?);
        tokens.push(item);
    }
    tokens.sort_by_key(|t| t["id"].as_u64());
    let merges = fs::read_to_string(dir.join("merges.txt"))?;
    let pairs: Vec<_> = merges
        .lines()
        .filter(|s| !s.starts_with("#version:") && !s.is_empty())
        .collect();
    let tokenizer = json!({
        "version": "1.0",
        "added_tokens": tokens,
        "decoder": {"type":"ByteLevel","add_prefix_space":false,"trim_offsets":false,"use_regex":false},
        "model": {"type":"BPE","vocab":read("vocab.json")?,"merges":pairs}
    });
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec(&tokenizer)?)?;
    fs::rename(tmp, path)?;
    Ok(())
}
