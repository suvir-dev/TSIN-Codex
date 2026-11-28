/** Test signals for the development loopback harness. */
import { DEFAULT_WAVE_PROFILE, GGWAVE_SAMPLE_RATE, encodeToWaveform } from "../lib/wave";
import type { WaveProtocol } from "../lib/wave";

export const MESSAGES = {
  hello: "hello",
  medium: "loopback test 123, can you hear me?",
  long: "The quick brown fox jumps over the lazy dog near the riverbank at dawn.",
  unicode: "café ☕ – héllo wörld",
} as const;

export interface TestPlan {
  samples: Float32Array;
  segments: Array<{ name: string; start: number; length: number; text?: string }>;
}

/** Exponential sine sweep, the standard signal for measuring an impulse response. */
export function exponentialSweep(sampleRate: number, startHz: number, endHz: number, seconds: number, amplitude: number): Float32Array {
  const length = Math.round(sampleRate * seconds);
  const output = new Float32Array(length);
  const rate = Math.log(endHz / startHz);
  const fade = Math.round(sampleRate * 0.02);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const phase = ((2 * Math.PI * startHz * seconds) / rate) * (Math.exp((t / seconds) * rate) - 1);
    const gain = Math.min(1, i / fade, (length - 1 - i) / fade);
    output[i] = amplitude * gain * Math.sin(phase);
  }
  return output;
}

/** Converts ggwave's 48 kHz output to another sample rate by linear interpolation. */
function toRate(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const output = new Float32Array(Math.floor((samples.length * to) / from));
  for (let i = 0; i < output.length; i += 1) {
    const position = (i * from) / to;
    const index = Math.floor(position);
    const next = Math.min(index + 1, samples.length - 1);
    output[i] = samples[index] + (samples[next] - samples[index]) * (position - index);
  }
  return output;
}

export async function buildTestPlan(sampleRate: number, params: URLSearchParams): Promise<TestPlan> {
  const parts: Array<{ name: string; samples: Float32Array; text?: string }> = [];
  const silence = (seconds: number) => new Float32Array(Math.round(sampleRate * seconds));
  const steps = (params.get("plan") ?? "sweep,hello,medium,long").split(",");
  parts.push({ name: "silence", samples: silence(0.6) });
  for (const step of steps) {
    if (step === "sweep") {
      parts.push({ name: "sweep", samples: exponentialSweep(sampleRate, 1_000, 16_000, 3, 0.5) });
      parts.push({ name: "silence", samples: silence(1) });
    } else if (step === "sweep-high") {
      // Covers the near-ultrasound band used by ggwave's ultrasound protocols.
      parts.push({ name: "sweep", samples: exponentialSweep(sampleRate, 1_000, Math.min(22_000, sampleRate * 0.46), 3, 0.5) });
      parts.push({ name: "silence", samples: silence(1) });
    } else if (step in MESSAGES) {
      const text = MESSAGES[step as keyof typeof MESSAGES];
      const profile = {
        protocol: (params.get("protocol") ?? DEFAULT_WAVE_PROFILE.protocol) as WaveProtocol,
        volume: Number(params.get("volume") ?? DEFAULT_WAVE_PROFILE.volume),
      };
      const samples = toRate(await encodeToWaveform(text, profile), GGWAVE_SAMPLE_RATE, sampleRate);
      parts.push({ name: `${step}-${profile.protocol}`, samples, text });
      parts.push({ name: "silence", samples: silence(0.6) });
    }
  }
  const total = parts.reduce((sum, part) => sum + part.samples.length, 0);
  const samples = new Float32Array(total);
  const segments: TestPlan["segments"] = [];
  let offset = 0;
  for (const part of parts) {
    samples.set(part.samples, offset);
    segments.push({ name: part.name, start: offset, length: part.samples.length, text: part.text });
    offset += part.samples.length;
  }
  return { samples, segments };
}
