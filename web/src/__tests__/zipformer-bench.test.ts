import { afterEach, describe, expect, it, vi } from "vitest";
import { pairCacheNames, runZipformerBench } from "../bench/zipformer-bench";

const create = vi.hoisted(() => vi.fn());
vi.mock("onnxruntime-web", () => ({ env: { wasm: {} }, InferenceSession: { create }, Tensor: class {} }));

describe("pairCacheNames", () => {
  it("pairs ordered encoder cache inputs and outputs", () => {
    expect(pairCacheNames(["x", "cached_len", "cached_key"], ["encoder_out", "new_len", "new_key"])).toEqual([
      { input: "cached_len", output: "new_len" },
      { input: "cached_key", output: "new_key" },
    ]);
  });

  it("rejects models whose state counts do not match", () => {
    expect(() => pairCacheNames(["x", "cache"], ["encoder_out"])).toThrow("cache count mismatch");
  });
});

describe("runZipformerBench", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setup() {
    vi.stubGlobal("caches", undefined);
    vi.stubGlobal("fetch", async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }));
    const table = vi.spyOn(console, "table").mockImplementation(() => {});
    const release = vi.fn();
    const features = { data: new Float32Array(2), dims: [1, 2, 1] };
    const state = { data: new BigInt64Array(1) };
    const encoder = vi.fn(async () => ({ features, state }));
    const decoder = vi.fn(async () => ({ decoded: { data: new Float32Array(1) } }));
    const joiner = vi.fn(async () => ({ logits: { data: new Float32Array(2) } }));
    const scalar = { shape: [1] };
    create.mockReset()
      .mockResolvedValueOnce({
        inputNames: ["x", "cache"], outputNames: ["features", "state"],
        inputMetadata: { cache: { ...scalar, type: "int64" } }, run: encoder, release,
      })
      .mockResolvedValueOnce({ inputNames: [], outputNames: ["decoded"], run: decoder, release })
      .mockResolvedValueOnce({ inputNames: ["a", "b"], inputMetadata: { a: scalar, b: scalar }, run: joiner, release });
    return { table, release, features, decoder, joiner };
  }

  it("accepts zero outputs and integer state and runs the joiner for every frame", async () => {
    const { table, joiner } = setup();
    const result = await runZipformerBench({ chunks: 4, backend: "webgpu", baseUrl: "/models" });
    expect(result.backend).toBe("webgpu");
    expect(joiner).toHaveBeenCalledTimes(8);
    expect(table).toHaveBeenCalledOnce();
  });

  it.each(["encoder", "decoder", "joiner"] as const)("rejects non-finite %s output without reporting", async (stage) => {
    const { table, release, features, decoder, joiner } = setup();
    if (stage === "encoder") features.data[0] = NaN; // Outside the slice passed to the joiner.
    if (stage === "decoder") decoder.mockResolvedValueOnce({ decoded: { data: Float32Array.of(Infinity) } });
    if (stage === "joiner") {
      // Only the first frame of the measured chunk fails, after three warmup chunks.
      joiner.mockImplementation(async () => ({
        logits: { data: Float32Array.of(0, joiner.mock.calls.length === 7 ? -Infinity : 0) },
      }));
    }
    await expect(runZipformerBench({ chunks: 4 })).rejects.toThrow(`Non-finite ${stage} output`);
    expect(table).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(3);
  });
});
