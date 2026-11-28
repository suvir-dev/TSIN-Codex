import { describe, expect, it } from "vitest";
import { ProtocolError } from "./protocol";
import { impairSamples } from "./channel";
import { simulate } from "./audio";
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
import { sequence, shapeSpectrum, throughMeasuredRoom } from "./test-channel";
import { fft, nextPowerOfTwo } from "./fft";

const SR = GGWAVE_SAMPLE_RATE;
const LONG = "The quick brown fox jumps over the lazy dog near the riverbank at dawn.";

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

  it("decodes several messages in one listening session, in order", async () => {
    const audio = sequence(SR, [0.4, await encodeToWaveform("first"), 0.5, await encodeToWaveform("second message"), 1, await encodeToWaveform("third 🐦")]);
    expect(messages(await receiveAll(audio, SR))).toEqual(["first", "second message", "third 🐦"]);
  });

  it("re-frames audio for ggwave, so any chunk size works", async () => {
    // ggwave itself silently fails unless fed whole 1024-sample frames.
    const audio = sequence(SR, [0.3, await encodeToWaveform("any chunk size"), 0.3, await encodeToWaveform("still works")]);
    for (const chunk of [128, 1000, 4096]) {
      expect(messages(await receiveAll(audio, SR, chunk))).toEqual(["any chunk size", "still works"]);
    }
  });

  it("decodes 44.1 kHz capture by resampling to 48 kHz", async () => {
    const at48k = sequence(SR, [0.3, await encodeToWaveform("captured at 44.1 kHz"), 0.3]);
    const at44k = new LinearResampler(SR, 44_100).process(at48k);
    expect(messages(await receiveAll(at44k, 44_100, 1024))).toEqual(["captured at 44.1 kHz"]);
  });

  it("reports a message while still listening, soon after it ends", async () => {
    const message = await encodeToWaveform("live");
    const audio = sequence(SR, [0.5, message, 3]);
    const receiver = await WaveReceiver.create(SR);
    let heardAt = -1;
    try {
      for (let offset = 0; offset < audio.length && heardAt < 0; offset += 1024) {
        if (messages(receiver.push(audio.subarray(offset, offset + 1024))).includes("live")) heardAt = offset + 1024;
      }
    } finally {
      receiver.close();
    }
    const end = Math.round(SR * 0.5) + message.length;
    expect(heardAt).toBeGreaterThan(0);
    expect((heardAt - end) / SR).toBeLessThan(0.5);
  });

  it("releases ggwave instances, so repeated simulations keep working", async () => {
    for (let run = 0; run < 6; run += 1) {
      await expect(simulate(`run ${run}`)).resolves.toEqual({ decodedText: `run ${run}`, passed: true });
    }
    const failure = await simulate("x".repeat(129));
    expect(failure.passed).toBe(false);
    expect(failure.error).toContain("128");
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

  it("decodes the ultrasound band through echo and noise", async () => {
    const audio = await encodeToWaveform(LONG, undefined, ULTRASOUND_BAND_START_HZ);
    const received = impairSamples(audio, SR, { echo: { decayMs: 100, directToEchoDb: 3 }, noiseAmplitude: 0.05, seed: 8 });
    expect(messages(await receiveAll(received, SR, 1024, ULTRASOUND_BAND_START_HZ))).toEqual([LONG]);
  });

  it("only moves the audible protocols, and refuses bands a capture rate cannot hold", async () => {
    await expect(encodeToWaveform("hi", { protocol: "ultrasound-normal", volume: 50 }, 10_000)).rejects.toSatisfy(
      (error) => error instanceof ProtocolError && error.code === "invalid-profile",
    );
    await expect(WaveReceiver.create(44_100, MAX_BAND_START_HZ)).rejects.toSatisfy(
      (error) => error instanceof ProtocolError && error.code === "invalid-sample-rate",
    );
  });

  it("simulates on the chosen band", async () => {
    await expect(simulate("simulated ultrasound", {}, { bandStartHz: ULTRASOUND_BAND_START_HZ })).resolves.toEqual({
      decodedText: "simulated ultrasound",
      passed: true,
    });
  });
});

describe("ggwave through realistic channels", () => {
  it("decodes through the measured MacBook room while a speaker limiter turns the sound down", async () => {
    const received = impairSamples(throughMeasuredRoom(await encodeToWaveform(LONG)), SR, {
      gainChangeDb: -10,
      leadingSilenceMs: 1_300,
      timingScale: 1.00015,
      noiseAmplitude: 0.01,
      seed: 7,
    });
    expect(messages(await receiveAll(received, SR))).toEqual([LONG]);
  });

  it("decodes with echo stronger than the direct sound", async () => {
    const received = impairSamples(await encodeToWaveform(LONG), SR, {
      echo: { decayMs: 150, directToEchoDb: -3 },
      noiseAmplitude: 0.02,
      seed: 3,
    });
    expect(messages(await receiveAll(received, SR))).toEqual([LONG]);
  });

  it("decodes when tones fall into deep notches", async () => {
    const notches = [2_300, 3_100, 3_900, 4_600, 5_300, 5_900];
    const shaped = shapeSpectrum(throughMeasuredRoom(await encodeToWaveform(LONG)), SR, (hz) =>
      -notches.reduce((sum, center) => sum + 30 * Math.exp(-(((hz - center) / 60) ** 2)), 0));
    expect(messages(await receiveAll(shaped, SR))).toEqual([LONG]);
  });

  it("finds nothing in noise", async () => {
    const noise = impairSamples(new Float32Array(SR * 8), SR, { noiseAmplitude: 0.5, seed: 9 });
    expect(await receiveAll(noise, SR)).toEqual([]);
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

  it("makes simulator impairments repeatable with a seed", async () => {
    const audio = await encodeToWaveform("repeatable");
    const options = { leadingSilenceMs: 40, noiseAmplitude: 0.02, echo: { decayMs: 80, directToEchoDb: 6 }, seed: 123 };
    expect(impairSamples(audio, SR, options)).toEqual(impairSamples(audio, SR, options));
  });
});
