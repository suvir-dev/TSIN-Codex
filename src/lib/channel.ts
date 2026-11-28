/**
 * Simulated acoustic channel used by the simulator and tests: room echo,
 * loudness changes, clock skew, noise, and a late start. Deterministic for a
 * given seed.
 */

export interface SampleImpairments {
  /** Silence before transmission, modeling when the receiver started listening. */
  leadingSilenceMs?: number;
  /** Uniform time stretch modeling sender/receiver clock difference (1.0002 = +200 ppm). */
  timingScale?: number;
  /** Peak additive uniform noise, from 0 through 1. */
  noiseAmplitude?: number;
  /** Seed for repeatable noise and echo; zero is treated as a fixed non-zero seed. */
  seed?: number;
  /** Room echo: exponentially decaying reflections. */
  echo?: { decayMs: number; directToEchoDb: number };
  /** Loudness change across the signal in dB, like a speaker limiter engaging. */
  gainChangeDb?: number;
}

function xorshift(seed: number): () => number {
  let state = seed >>> 0 || 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0xffffffff;
  };
}

/** Applies repeatable simulator-only echo, loudness change, clock skew, noise, and leading silence. */
export function impairSamples(
  samples: Float32Array,
  sampleRate: number,
  impairments: SampleImpairments = {},
): Float32Array {
  const leadingSilenceMs = impairments.leadingSilenceMs ?? 0;
  const timingScale = impairments.timingScale ?? 1;
  const noiseAmplitude = impairments.noiseAmplitude ?? 0;
  if (!Number.isFinite(leadingSilenceMs) || leadingSilenceMs < 0) {
    throw new RangeError("Leading silence must be zero or greater.");
  }
  if (!Number.isFinite(timingScale) || timingScale <= 0) {
    throw new RangeError("Timing scale must be greater than zero.");
  }
  if (!Number.isFinite(noiseAmplitude) || noiseAmplitude < 0 || noiseAmplitude > 1) {
    throw new RangeError("Noise amplitude must be between zero and one.");
  }
  const random = xorshift(impairments.seed ?? 0x6d2b79f5);

  let signal = samples;
  if (impairments.echo) {
    const { decayMs, directToEchoDb } = impairments.echo;
    const tailLength = Math.round((sampleRate * decayMs * 3) / 1000);
    const spacing = 23;
    const taps: Array<[number, number]> = [];
    let energy = 0;
    for (let delay = Math.round(sampleRate * 0.0008); delay < tailLength; delay += spacing) {
      const gain = (random() * 2 - 1) * Math.exp(-delay / ((sampleRate * decayMs) / 1000 / 2.3));
      taps.push([delay, gain]);
      energy += gain * gain;
    }
    const scale = energy > 0 ? Math.sqrt(10 ** (-directToEchoDb / 10) / energy) : 0;
    const echoed = new Float32Array(samples.length + tailLength);
    echoed.set(samples);
    for (const [delay, gain] of taps) {
      const g = gain * scale;
      for (let i = 0; i < samples.length; i += 1) echoed[i + delay] += g * samples[i];
    }
    signal = echoed;
  }

  if (impairments.gainChangeDb) {
    const changed = new Float32Array(signal.length);
    for (let i = 0; i < signal.length; i += 1) {
      changed[i] = signal[i] * 10 ** ((impairments.gainChangeDb * (i / signal.length)) / 20);
    }
    signal = changed;
  }

  const stretchedLength = Math.max(0, Math.round(signal.length * timingScale));
  const leadingSamples = Math.round((leadingSilenceMs * sampleRate) / 1000);
  const output = new Float32Array(leadingSamples + stretchedLength);
  for (let index = 0; index < stretchedLength; index += 1) {
    const sourcePosition = index / timingScale;
    const left = Math.min(Math.floor(sourcePosition), signal.length - 1);
    const right = Math.min(left + 1, signal.length - 1);
    const fraction = sourcePosition - left;
    output[leadingSamples + index] = signal[left] * (1 - fraction) + signal[right] * fraction;
  }

  if (noiseAmplitude > 0) {
    for (let index = 0; index < output.length; index += 1) output[index] += (random() * 2 - 1) * noiseAmplitude;
  }
  return output;
}
