use std::path::Path;

use anyhow::Result;
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState,
};

pub struct Engine {
    state: WhisperState,
}

impl Engine {
    pub fn load(path: &Path) -> Result<Self> {
        let mut options = WhisperContextParameters::default();
        options.use_gpu(cfg!(target_os = "macos"));
        let context = WhisperContext::new_with_params(path, options)?;
        Ok(Self {
            state: context.create_state()?,
        })
    }

    /// Transcribe an independent utterance of mono PCM16 at 16 kHz.
    pub fn decode(&mut self, samples: &[i16]) -> Result<String> {
        if samples.iter().all(|&s| s == 0) {
            return Ok(String::new());
        }
        let mut audio = vec![0.0; samples.len()];
        whisper_rs::convert_integer_to_float_audio(samples, &mut audio)?;
        // Reuse the Metal buffers, but never prime one request with another's transcript.
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_no_context(true);
        params.set_language(None);
        params.set_translate(false);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_suppress_blank(true);
        params.set_suppress_nst(true);
        self.state.full(params, &audio)?;
        let mut text = String::new();
        for segment in self.state.as_iter() {
            text.push_str(&segment.to_str_lossy()?);
        }
        Ok(text.trim().to_owned())
    }
}
