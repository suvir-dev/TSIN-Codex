import { describe, expect, it } from "vitest";
import { ProtocolError } from "./protocol";
import {
  AUDIBLE_BAND_START_HZ,
  BAND_WIDTH_HZ,
  DEFAULT_WAVE_PROFILE,
  GGWAVE_BIN_HZ,
  GGWAVE_SAMPLE_RATE,
  LinearResampler,
  MAX_BAND_START_HZ,
  ULTRASOUND_BAND_START_HZ,
  WaveReceiver,
  bandRange,
  encodeToWaveform,
  receiveAll,
  snapBandStart,
  validateWaveProfile,
} from "./wave";
import type { WaveEvent, WaveProtocol } from "./wave";
import { fft, nextPowerOfTwo } from "./fft";

const SR = GGWAVE_SAMPLE_RATE;

function messages(events: WaveEvent[]): string[] {
  return events.flatMap((event) => (event.type === "message" ? [event.text] : []));
}

async function expectProtocolError(action: () => Promise<unknown>, code: ProtocolError["code"]): Promise<void> {
  await expect(action()).rejects.toSatisfy((error) => error instanceof ProtocolError && error.code === code);
}

describe("ggwave profile", () => {
  it("defaults to the audible normal protocol at volume 80", () => {
    expect(DEFAULT_WAVE_PROFILE).toEqual({ protocol: "audible-normal", volume: 80 });
  });

  it("rejects unknown protocols and out-of-range volumes", () => {
    expect(() => validateWaveProfile({ protocol: "loud" as WaveProtocol, volume: 50 })).toThrow(ProtocolError);
    expect(() => validateWaveProfile({ protocol: "audible-fast", volume: 0 })).toThrow(ProtocolError);
    expect(() => validateWaveProfile({ protocol: "audible-fast", volume: 101 })).toThrow(ProtocolError);
  });
});

describe("ggwave encode and decode", () => {
  it("round-trips with every audible protocol", async () => {
    for (const protocol of ["audible-normal", "audible-fast", "audible-fastest"] as const) {
      const audio = await encodeToWaveform("hello", { protocol, volume: 50 });
      expect(messages(await receiveAll(audio, SR))).toEqual(["hello"]);
    }
  });

  it("round-trips multibyte UTF-8 and the 128-byte maximum", async () => {
    for (const text of ["café ☕ – héllo wörld", "x".repeat(128)]) {
      expect(messages(await receiveAll(await encodeToWaveform(text), SR))).toEqual([text]);
    }
  });

  it("rejects invalid messages before making any sound", async () => {
    await expectProtocolError(() => encodeToWaveform(""), "empty-message");
    await expectProtocolError(() => encodeToWaveform("x".repeat(129)), "message-too-long");
    await expectProtocolError(() => encodeToWaveform("\ud800"), "invalid-utf8");
  });
});

describe("frame alignment", () => {
  it("decodes clean audio at every frame alignment", async () => {
    // A single ggwave decoder misses this message at a few alignments (e.g. 144,
    // 400, 656, 912 samples); the second, offset decoder covers them.
    const audio = await encodeToWaveform("band test 123");
    for (let offset = 0; offset < 1024; offset += 16) {
      const shifted = new Float32Array(audio.length + offset);
      shifted.set(audio, offset);
      expect(messages(await receiveAll(shifted, SR))).toEqual(["band test 123"]);
    }
  });
});

describe("frequency bands", () => {
  it("snaps band starts to ggwave's frequency grid and supported range", () => {
    expect(snapBandStart(1_000)).toBe(AUDIBLE_BAND_START_HZ);
    expect(snapBandStart(99_000)).toBeLessThanOrEqual(MAX_BAND_START_HZ);
    expect(snapBandStart(ULTRASOUND_BAND_START_HZ)).toBe(15_000);
    const snapped = snapBandStart(12_345);
    expect(Number.isInteger((snapped - AUDIBLE_BAND_START_HZ) / GGWAVE_BIN_HZ)).toBe(true);
    expect(bandRange(15_000)).toEqual({ low: 15_000, high: 15_000 + BAND_WIDTH_HZ });
  });

  it("round-trips across the range, including near-ultrasound", async () => {
    for (const band of [4_000, 8_000, 12_000, ULTRASOUND_BAND_START_HZ, 16_500, MAX_BAND_START_HZ]) {
      const audio = await encodeToWaveform("band check ✓", undefined, band);
      expect(messages(await receiveAll(audio, SR, 1024, band))).toEqual(["band check ✓"]);
    }
  });

  it("keeps a moved transmission's energy inside its band", async () => {
    const audio = await encodeToWaveform("in band", undefined, 12_000);
    const { low, high } = bandRange(12_000);
    const size = nextPowerOfTwo(audio.length);
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    re.set(audio);
    fft(re, im);
    let inside = 0;
    let total = 0;
    for (let k = 1; k < size / 2; k += 1) {
      const power = re[k] * re[k] + im[k] * im[k];
      const hz = (k * SR) / size;
      total += power;
      // ggwave's tone switching spreads a little past the nominal edges; the
      // shifter passes 700 Hz either side. Nothing may land anywhere else
      // (no mirror image, nothing left in the audible band).
      if (hz >= low - 800 && hz <= high + 800) inside += power;
    }
    expect(inside / total).toBeGreaterThan(0.999);
  });

  it("does not hear a message sent on a different band", async () => {
    const audio = await encodeToWaveform("wrong band", undefined, 10_000);
    expect(await receiveAll(audio, SR, 1024, 6_000)).toEqual([]);
    expect(await receiveAll(audio, SR, 1024, 14_000)).toEqual([]);
  });

  it("only moves the audible protocols, and refuses bands a capture rate cannot hold", async () => {
    await expect(encodeToWaveform("hi", { protocol: "ultrasound-normal", volume: 50 }, 10_000)).rejects.toSatisfy(
      (error) => error instanceof ProtocolError && error.code === "invalid-profile",
    );
    await expect(WaveReceiver.create(44_100, MAX_BAND_START_HZ)).rejects.toSatisfy(
      (error) => error instanceof ProtocolError && error.code === "invalid-sample-rate",
    );
  });
});

describe("helpers", () => {
  it("resamples a tone without changing its frequency", () => {
    const input = Float32Array.from({ length: 44_100 }, (_, i) => Math.sin((2 * Math.PI * 1_000 * i) / 44_100));
    const output = new LinearResampler(44_100, 48_000).process(input);
    expect(Math.abs(output.length - 48_000)).toBeLessThan(3);
    let crossings = 0;
    for (let i = 1; i < output.length; i += 1) if (output[i - 1] < 0 && output[i] >= 0) crossings += 1;
    expect(Math.abs(crossings - 1_000)).toBeLessThanOrEqual(1);
  });
});
