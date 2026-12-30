import { describe, expect, it } from "vitest";
import { appendMicFrames, createMicDownsampler, MIC_VAD_SR } from "../lib/mic-vad";

describe("createMicDownsampler", () => {
  it.each([44100, 48000])("keeps the same samples across callback sizes at %i Hz", (rate) => {
    const input = Float32Array.from({ length: rate }, (_, i) => (i % 101) / 100);
    const expected = createMicDownsampler(rate)(input);
    expect(expected).toHaveLength(MIC_VAD_SR);

    for (const sizes of [[128], [4096], [1, 7, 2, 513, 31]]) {
      const downsample = createMicDownsampler(rate);
      const output: number[] = [];
      let offset = 0;
      for (let i = 0; offset < input.length; i++) {
        const size = sizes[i % sizes.length];
        output.push(...downsample(input.subarray(offset, offset + size)));
        offset += size;
      }
      expect(output).toHaveLength(MIC_VAD_SR);
      expect(Float32Array.from(output)).toEqual(expected);
    }
  });

  it("keeps rounded averaging boundaries across partial windows", () => {
    const downsample = createMicDownsampler(44100);
    expect(downsample(Float32Array.of(1, 2))).toHaveLength(0);
    expect(downsample(Float32Array.of(3, 4, 5, 6, 7, 8))).toEqual(Float32Array.of(2, 5, 7.5));
  });

  it("returns the original 16 kHz buffer", () => {
    const input = Float32Array.of(0, 0.5, -0.5);
    expect(createMicDownsampler(MIC_VAD_SR)(input)).toBe(input);
  });
});

describe("appendMicFrames", () => {
  it("chunks random-sized pushes without losing samples", () => {
    const frameSize = 320;
    const input = Float32Array.from({ length: 10_123 }, (_, i) => i);
    const frames: Float32Array[] = [];
    const offsets: number[] = [];
    let carry: Float32Array = new Float32Array(0);
    let cursor = 0;
    let inputOffset = 0;
    let seed = 0x12345678;

    while (inputOffset < input.length) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const pushSize = Math.min(1 + (seed % 701), input.length - inputOffset);
      const result = appendMicFrames(carry, input.slice(inputOffset, inputOffset + pushSize), frameSize, cursor);
      frames.push(...result.frames.map((frame) => frame.samples));
      offsets.push(...result.frames.map((frame) => frame.offsetSamples));
      carry = result.carry;
      cursor = result.cursor;
      inputOffset += pushSize;
    }

    expect(frames.every((frame) => frame.length === frameSize)).toBe(true);
    expect(carry.length).toBeLessThan(frameSize);
    expect(offsets).toEqual(offsets.map((_, i) => i * frameSize));
    expect(offsets.every((offset, i) => i === 0 || offset > offsets[i - 1])).toBe(true);

    const reconstructed = Float32Array.from([...frames.flatMap((frame) => [...frame]), ...carry]);
    expect(reconstructed).toEqual(input);
  });
});
