import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Capture the mic-vad callbacks so the test can fire a "spoken" segment, and
// stub the heavy/native bits (mic, SenseVoice, WebLLM) so we test ONLY the
// cross-device routing: a transcript hops A→B into a translate node and the
// translated result hops B→A into a sink.
const h = vi.hoisted(() => ({
  mic: null as null | { onSegment: (s: Float32Array, ms: number) => void },
  translateCalls: [] as Array<{ text: string; lang: string; sourceLang?: string; promptTemplate?: string }>,
}));

vi.mock("../lib/mic-vad", () => ({
  MIC_VAD_SR: 16000,
  startMicVad: async (opts: { onSegment: (s: Float32Array, ms: number) => void }) => {
    h.mic = { onSegment: opts.onSegment };
    return { stop: async () => {} };
  },
}));

vi.mock("../providers/stt/sensevoice", () => ({
  warmSenseVoice: async () => {},
  sttRecognize: async () => ({ text: "hello world", lang: "zh" }),
}));

vi.mock("../providers/translate/webllm", () => ({
  webllmTranslate: {
    isAvailable: () => true,
    warm: async () => {},
    // Echo the target language so the assertion proves the right node ran.
    translate: async (text: string, lang: string, _model?: string, sourceLang?: string, promptTemplate?: string) => {
      h.translateCalls.push({ text, lang, sourceLang, promptTemplate });
      return `[${lang}] ${text}`;
    },
  },
}));

import { GraphRuntime, type Transport } from "../graph/runtime";
import type { EdgeFrame } from "../graph/frames";
import { emptyGraph, type VoiceGraph } from "../graph/model";
import { browserTranslate, disposeBrowserTranslate } from "../providers/translate/browser-translator";
import { webllmTranslate } from "../providers/translate/webllm";

/** Two-device in-memory mesh: each side's send() delivers to the other's receiver. */
function meshPair() {
  const recv: Record<string, ((f: EdgeFrame) => void) | null> = { A: null, B: null };
  const make = (other: "A" | "B"): Transport => ({
    send: (_to, frame) => { recv[other]?.(frame); return true; },
    setReceiver: (cb) => {
      recv[other === "A" ? "B" : "A"] = cb;
    },
  });
  return { transportA: make("B"), transportB: make("A") };
}

function flush(ticks = 12): Promise<void> {
  return new Promise((res) => {
    let n = 0;
    const step = () => (++n >= ticks ? res() : setTimeout(step, 0));
    setTimeout(step, 0);
  });
}

function distGraph(): VoiceGraph {
  const g = emptyGraph();
  g.nodes = {
    mic: { id: "mic", type: "mic-vad", device: "A", pos: { x: 0, y: 0 } },
    stt: { id: "stt", type: "stt", device: "A", pos: { x: 0, y: 0 } },
    tr: { id: "tr", type: "translate", device: "B", pos: { x: 0, y: 0 }, config: { lang: "Japanese", promptTemplate: "Translate {text} into {target_language}." } },
    sink: { id: "sink", type: "sink", device: "A", pos: { x: 0, y: 0 } },
  };
  g.edges = [
    { id: "e1", source: "mic", sourceHandle: "out", target: "stt", targetHandle: "in" },
    { id: "e2", source: "stt", sourceHandle: "out", target: "tr", targetHandle: "in" },
    { id: "e3", source: "tr", sourceHandle: "out", target: "sink", targetHandle: "in" },
  ];
  return g;
}

describe("cross-device translate routing", () => {
  beforeEach(() => {
    h.mic = null;
    h.translateCalls = [];
  });

  it("routes stt@A → translate@B → sink@A across the mesh", async () => {
    const graph = distGraph();
    const { transportA, transportB } = meshPair();
    const deviceIds = ["A", "B"];
    const sunk: string[] = [];

    const rtA = new GraphRuntime(graph, {
      self: { myId: "A", deviceIds, transport: transportA },
      onSink: (_id, tr) => sunk.push(tr.text),
    });
    const rtB = new GraphRuntime(graph, {
      self: { myId: "B", deviceIds, transport: transportB },
    });

    await rtA.start();
    await rtB.start();

    // "speak" on device A: fires mic → stt(@A) → transcript hops to translate(@B)
    // → translated text hops back to sink(@A).
    expect(h.mic).not.toBeNull();
    h.mic!.onSegment(new Float32Array(3200).fill(0.1), 200); // ≥ MIN_STT_SAMPLES (a real ~0.2s utterance)
    await flush();

    expect(sunk).toEqual(["[Japanese] hello world"]);
    expect(h.translateCalls).toEqual([{
      text: "hello world",
      lang: "Japanese",
      sourceLang: "zh",
      promptTemplate: "Translate {text} into {target_language}.",
    }]);

    await rtA.stop();
    await rtB.stop();
  });

  it("runs the translate model only on its owning device", async () => {
    const graph = distGraph();
    const { transportA, transportB } = meshPair();
    const warmA = vi.spyOn(webllmTranslate, "warm");

    // Device A owns no translate node, so it must not warm a translate model.
    const rtA = new GraphRuntime(graph, { self: { myId: "A", deviceIds: ["A", "B"], transport: transportA } });
    await rtA.start();
    expect(warmA).not.toHaveBeenCalled();

    // Device B owns the translate node → it warms exactly that model.
    const rtB = new GraphRuntime(graph, { self: { myId: "B", deviceIds: ["A", "B"], transport: transportB } });
    await rtB.start();
    expect(warmA).toHaveBeenCalledTimes(1);

    await rtA.stop();
    await rtB.stop();
  });
});

describe("translate output language", () => {
  afterEach(async () => {
    await disposeBrowserTranslate();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Run only the translator's device and inject a text-only transcript.
  async function route(lang?: string, type: "translate" | "browser-translate-api" = "translate") {
    const graph = distGraph();
    graph.nodes.tr.type = type;
    const { transportA, transportB } = meshPair();
    const output = new Promise<EdgeFrame>((resolve) => transportA.setReceiver(resolve));
    const onError = vi.fn();
    const rt = new GraphRuntime(graph, { self: { myId: "B", deviceIds: ["A", "B"], transport: transportB }, onError });
    await rt.start();
    const timing = { tStartMs: 125, tEndMs: 875 };
    transportA.send("B", { kind: "edge", target: "tr", port: "in", mtype: "transcript", text: "Hello", lang, ...timing });
    const frame = await output;
    await rt.stop();
    expect(frame).toMatchObject(timing);
    return { frame, onError };
  }

  it.each(["en-US", undefined])("keeps the source language %s when translation is unavailable", async (lang) => {
    vi.spyOn(webllmTranslate, "isAvailable").mockReturnValue(false);
    const translate = vi.spyOn(webllmTranslate, "translate");
    const { frame } = await route(lang);
    expect(translate).not.toHaveBeenCalled();
    expect(frame.text).toBe("Hello");
    expect(frame.lang).toBe(lang);
  });

  it("keeps the source language and reports a translation error", async () => {
    const error = new Error("translation failed");
    vi.spyOn(webllmTranslate, "translate").mockRejectedValue(error);
    const { frame, onError } = await route("en");
    expect(onError).toHaveBeenCalledWith(error);
    expect(frame).toMatchObject({ text: "Hello", lang: "en" });
  });

  function mockBrowser(translate: (text: string) => Promise<string>) {
    vi.spyOn(browserTranslate, "warm").mockResolvedValue(undefined);
    vi.stubGlobal("Translator", {
      availability: async () => "available",
      create: async () => ({ translate }),
    });
  }

  it("keeps the source language on an internal browser translator failure", async () => {
    mockBrowser(async () => { throw new Error("translation failed"); });
    const { frame } = await route("en", "browser-translate-api");
    expect(frame).toMatchObject({ text: "Hello", lang: "en" });
    expect(await browserTranslate.translate("Hello", "Japanese", undefined, "en")).toBe("Hello");
  });

  it.each(["Hello", "[Japanese] Hello"])("labels successful browser output %s with the target language", async (text) => {
    mockBrowser(async () => text);
    const { frame } = await route("en", "browser-translate-api");
    expect(frame).toMatchObject({ text, lang: "ja" });
  });

  it("uses the target language code after successful translation", async () => {
    const { frame } = await route("en");
    expect(frame).toMatchObject({ text: "[Japanese] Hello", lang: "ja" });
  });
});
