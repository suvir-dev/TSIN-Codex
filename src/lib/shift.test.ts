import { describe, expect, it } from "vitest";
import { FrequencyShifter } from "./shift";
import { fft, nextPowerOfTwo } from "./fft";

const SR = 48_000;

function tone(hz: number, seconds = 0.5): Float32Array {
  return Float32Array.from({ length: Math.round(SR * seconds) }, (_, i) => Math.sin((2 * Math.PI * hz * i) / SR));
}

/** Power at a frequency (± 30 Hz), in dB relative to the strongest bin. */
function spectrum(signal: Float32Array): (hz: number) => number {
  const size = nextPowerOfTwo(signal.length);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  re.set(signal);
  fft(re, im);
  const power = Array.from({ length: size / 2 }, (_, k) => re[k] * re[k] + im[k] * im[k]);
  const peak = Math.max(...power);
  return (hz) => {
    const centre = Math.round((hz * size) / SR);
    const span = Math.ceil((30 * size) / SR);
    let best = 0;
    for (let k = centre - span; k <= centre + span; k += 1) best = Math.max(best, power[k] ?? 0);
    return 10 * Math.log10(best / peak + 1e-30);
  };
}

describe("frequency shifter", () => {
  it("moves a tone up without leaving a mirror image", () => {
    const shifted = new FrequencyShifter(SR, 1_200, 6_900, 13_125).process(tone(3_000));
    const level = spectrum(shifted);
    expect(level(16_125)).toBeGreaterThan(-1);
    expect(level(3_000)).toBeLessThan(-60);
    expect(level(13_125 - 3_000)).toBeLessThan(-60); // where plain mixing with a cosine would mirror it
  });

  it("moves a band down and rejects sound outside it", () => {
    const input = tone(16_000);
    const outside = tone(9_000);
    for (let i = 0; i < input.length; i += 1) input[i] += outside[i];
    const shifted = new FrequencyShifter(SR, 14_300, 20_000, -13_125).process(input);
    const level = spectrum(shifted);
    expect(level(2_875)).toBeGreaterThan(-1);
    expect(level(9_000 - 13_125 + 24_000)).toBeLessThan(-60);
    expect(Math.max(level(9_000), level(13_125 - 9_000))).toBeLessThan(-60);
  });

  it("gives the same output however the input is chunked", () => {
    const input = tone(4_000, 0.2);
    const whole = new FrequencyShifter(SR, 1_200, 6_900, 5_000).process(input);
    const shifter = new FrequencyShifter(SR, 1_200, 6_900, 5_000);
    const parts: number[] = [];
    for (let offset = 0; offset < input.length; offset += 333) parts.push(...shifter.process(input.subarray(offset, offset + 333)));
    expect(parts.length).toBe(whole.length);
    for (let i = 0; i < whole.length; i += 97) expect(parts[i]).toBeCloseTo(whole[i], 9);
  });

  it("rejects pass bands outside 0 Hz to half the sample rate", () => {
    expect(() => new FrequencyShifter(SR, 20_000, 25_000, 1_000)).toThrow(RangeError);
    expect(() => new FrequencyShifter(SR, 3_000, 2_000, 1_000)).toThrow(RangeError);
  });
});
