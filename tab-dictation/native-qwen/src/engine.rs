use anyhow::{Context, Result};
use candle_core::Device;
use qwen3_asr::{AsrInference, TranscribeOptions};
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
