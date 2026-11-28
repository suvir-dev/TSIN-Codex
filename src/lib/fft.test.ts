import { describe, expect, it } from "vitest";
import { fft, nextPowerOfTwo } from "./fft";

describe("fft", () => {
  it("matches a direct DFT and inverts", () => {
    const size = 64;
    const input = Float64Array.from({ length: size }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1));
    const re = Float64Array.from(input);
    const im = new Float64Array(size);
    fft(re, im);
    for (const k of [0, 1, 5, 17, 32, 63]) {
      let expectedRe = 0;
      let expectedIm = 0;
      for (let n = 0; n < size; n += 1) {
        expectedRe += input[n] * Math.cos((2 * Math.PI * k * n) / size);
        expectedIm -= input[n] * Math.sin((2 * Math.PI * k * n) / size);
      }
      expect(re[k]).toBeCloseTo(expectedRe, 9);
      expect(im[k]).toBeCloseTo(expectedIm, 9);
    }
    fft(re, im, true);
    for (let n = 0; n < size; n += 1) expect(re[n]).toBeCloseTo(input[n], 12);
  });

  it("rounds sizes up to a power of two", () => {
    expect(nextPowerOfTwo(1000)).toBe(1024);
    expect(nextPowerOfTwo(1024)).toBe(1024);
  });
});
