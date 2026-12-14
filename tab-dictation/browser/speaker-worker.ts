/// <reference lib="webworker" />
import { createWasmSession } from "../../packages/voiceprint-web/src/ort";
import { createVoiceprintExtractor } from "../../packages/voiceprint-web/src/extractor";

// Byte-identical mirror of the sherpa-onnx CAM++ Chinese/English FP32 model.
// Only a warm request can fetch this asset. The package enforces the length,
// SHA-256, input/output names and L2 normalization before returning a vector.
const MODEL = "https://huggingface.co/Luigi/campplus-zh-en-onnx/resolve/aa79cf9b8628a46ca362bf9bf7cde226a470a282/campplus_zh_en_fp32.onnx";
const base = new URL("./", self.location.href);
const model = {
  id: "campp-zh-en-fp32-v1",
  url: new URL("campp.onnx", base).href,
  bytes: 28_281_164,
  sha256: "aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2",
  precision: "fp32" as const,
};
// Only public, verified model weights enter this cache. Enrollment PCM
// and embeddings always remain in the worker's volatile memory.
let cache: Cache | undefined;
let hit = false;
const extractor = createVoiceprintExtractor(
  { model, wasmBaseUrl: base.href, minAudioMs: 1000 },
  {
    // Resolve only this logical model asset via the pinned HF download.
    // Its signed CDN redirect contains data, never runtime code or audio.
    async fetch(url, init) {
      if (url !== model.url) throw new Error("Unknown model");
      try {
        cache = await caches.open("otoji-campp-v1");
        const cached = await cache.match(MODEL);
        if (cached) {
          hit = true;
          return cached;
        }
      } catch { /* unavailable storage */ }
      return fetch(MODEL, {
        mode: "cors", credentials: "omit", referrerPolicy: "no-referrer",
        cache: "no-store", signal: init?.signal,
      });
    },
    async createSession(bytes, wasmBaseUrl) {
      // The extractor has checked the exact size and SHA-256 at this point.
      if (cache && !hit) {
        try { await cache.put(MODEL, new Response(bytes.buffer as ArrayBuffer)); }
        catch { /* over quota or disabled storage */ }
      }
      return createWasmSession(bytes, wasmBaseUrl);
    },
  },
);

const RATE = 16000;
// Local advisory filtering only. This threshold is not calibrated for identity.
const MIN_COSINE = 0.6;

function audible(pcm: Float32Array, enroll: boolean) {
  // Never authorize the tail of a long utterance using only its prefix.
  if (pcm.length < RATE * (enroll ? 6 : 1) || pcm.length > RATE * 30) return false;
  // Match the private service's coarse quality checks on 20 ms frames.
  // Reject clipping, stationary noise and high zero-crossing rates before DSP.
  let clipped = 0;
  for (const x of pcm) {
    if (!Number.isFinite(x) || Math.abs(x) > 1) return false;
    if (Math.abs(x) >= 0.999) clipped++;
  }
  if (clipped > pcm.length * 0.01) return false;
  const rms = [], lowCrossings = [];
  for (let i = 0; i + 320 <= pcm.length; i += 320) {
    let sum = 0, power = 0, crossings = 0;
    for (let j = i; j < i + 320; j++) {
      const x = pcm[j];
      sum += x;
      power += x * x;
      if (j > i && (x < 0) !== (pcm[j-1] < 0)) crossings++;
    }
    const level = Math.sqrt(Math.max(0, power / 320 - (sum / 320) ** 2));
    rms.push(level);
    if (crossings / 319 < 0.32) lowCrossings.push(level);
  }
  rms.sort((a, b) => a - b);
  const lo = rms[Math.floor(rms.length * 0.1)], hi = rms[Math.floor(rms.length * 0.9)];
  if (hi <= 2 * lo) return false;
  const threshold = Math.max(0.004, hi * 0.1);
  return lowCrossings.filter(r => r >= threshold).length >= (enroll ? 150 : 25);
}

type Request = { type: "warm" } | { type: "enroll"; samples: Float32Array }
  | { type: "verify"; samples: Float32Array; id: number };

let reference: Float32Array | undefined;
let failed = false;
let pending = Promise.resolve();

async function handle(data: Request) {
  if (failed) return;
  if (data.type === "warm") {
    try {
      await extractor.warm(true);
    } catch (error) {
      // Reject corrupted cached bytes. Allow the next opt-in to fetch afresh.
      if (hit && cache && (error as {code?: string})?.code === "artifact")
        await cache.delete(MODEL).catch(() => {});
      throw error;
    }
    self.postMessage({ type: "ready" });
    return;
  }
  if (!(data.samples instanceof Float32Array)) throw new Error("Invalid PCM");
  const pcm = data.samples;
  if (data.type === "enroll") {
    if (!audible(pcm, true)) throw new Error("Not enough audio");
    reference?.fill(0);
    reference = (await extractor.extract(pcm)).embedding;
    self.postMessage({ type: "enrolled" });
    return;
  }
  if (data.type !== "verify" || !Number.isSafeInteger(data.id)) throw new Error("Invalid request");
  let ok = false;
  if (reference && audible(pcm, false)) {
    const { embedding } = await extractor.extract(pcm);
    let score = 0;
    for (let i = 0; i < embedding.length; i++) score += embedding[i] * reference[i];
    embedding.fill(0);
    ok = score >= MIN_COSINE;
  }
  self.postMessage({ type: "verified", id: data.id, ok });
}

// One inference at a time, even if another utterance ends during verification.
// No PCM or embeddings leave the worker. Terminating it drops enrollment.
self.onmessage = ({ data }: MessageEvent<Request>) => {
  pending = pending.then(() => handle(data)).catch(() => {
    if (failed) return;
    failed = true;
    reference?.fill(0);
    reference = undefined;
    self.postMessage({ type: "error" });
    void extractor.dispose().catch(() => {});
  }).finally(() => {
    if (data && typeof data === "object" && "samples" in data && data.samples instanceof Float32Array) data.samples.fill(0);
  });
};
