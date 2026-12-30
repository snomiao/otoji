import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyGraph } from "../graph/model";
import { GraphRuntime } from "../graph/runtime";

function source() {
  return { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
}

async function speaker(pauseAt?: "setSinkId" | "resume" | "drain") {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const sources: ReturnType<typeof source>[] = [];
  const context = {
    state: pauseAt === "resume" || pauseAt === "setSinkId" ? "suspended" : "running",
    setSinkId: vi.fn(() => pending),
    resume: vi.fn(() => pending),
    close: vi.fn(async () => {}),
    destination: {},
    createBuffer: vi.fn((_channels: number, _length: number, _rate: number) => ({ copyToChannel: vi.fn() })),
    createBufferSource: () => {
      const node = source();
      sources.push(node);
      return node;
    },
  };
  const AudioContext = vi.fn(() => context);
  vi.stubGlobal("AudioContext", AudioContext);
  const graph = emptyGraph();
  if (pauseAt === "drain") graph.nodes.before = { id: "before", type: "sink", device: null, pos: { x: 0, y: 0 } };
  graph.nodes.out = {
    id: "out", type: "speaker", device: null, pos: { x: 0, y: 0 },
    config: pauseAt === "setSinkId" ? { sinkId: "headset" } : {},
  };
  const rt = new GraphRuntime(graph);
  await rt.start();
  const { nodes } = rt as unknown as { nodes: Map<string, { input(port: string, message: unknown): void }> };
  const out = nodes.get("out")!;
  const audio = { samples: new Float32Array(16), sampleRate: 16000, durationMs: 1 };
  const play = () => out.input("in", audio);
  return { rt, play, out, audio, AudioContext, context, sources, release };
}

describe("speaker playback", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not open a context if stopped before queued playback begins", async () => {
    const { rt, play, AudioContext } = await speaker();
    play();
    await rt.stop();
    play(); // Late delivery to the stopped node.
    await setImmediate();
    expect(AudioContext).not.toHaveBeenCalled();
  });

  it("skips the queue while graph stop is still draining earlier nodes", async () => {
    const { rt, play, AudioContext } = await speaker("drain");
    play();
    await rt.stop();
    expect(AudioContext).not.toHaveBeenCalled();
  });

  it.each(["setSinkId", "resume"] as const)("cancels playback paused in %s even across a restart", async (step) => {
    const { rt, play, context, release, sources } = await speaker(step);
    play();
    await setImmediate();
    expect(context[step]).toHaveBeenCalledOnce();
    await rt.stop();
    expect(context.close).toHaveBeenCalledOnce();
    await rt.start();
    release();
    await setImmediate();
    if (step === "setSinkId") expect(context.resume).not.toHaveBeenCalled();
    expect(sources).toHaveLength(0);
    await rt.stop();
  });

  it("stops the active source and drops the queue even if ended arrives late", async () => {
    const { rt, play, sources, context } = await speaker();
    play();
    play();
    await setImmediate();
    const ended = sources[0].onended!;
    await rt.stop();
    ended();
    await setImmediate();
    expect(sources).toHaveLength(1);
    expect(sources[0].stop).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it("plays segments and transcript audio in order without overlap", async () => {
    const { rt, play, out, audio, sources, context, AudioContext } = await speaker();
    play();
    out.input("in", { text: "next", audio: { ...audio, sampleRate: 24000 } });
    await setImmediate();
    expect(sources).toHaveLength(1);
    expect(sources[0].start).toHaveBeenCalledOnce();
    sources[0].onended!();
    await setImmediate();
    expect(sources[1].start).toHaveBeenCalledOnce();
    expect(context.createBuffer.mock.calls.map(([, , rate]) => rate)).toEqual([16000, 24000]);
    expect(AudioContext).toHaveBeenCalledOnce();
    sources[1].onended!();
    await setImmediate();
    await rt.stop();
    expect(sources[1].stop).not.toHaveBeenCalled();
  });
});
