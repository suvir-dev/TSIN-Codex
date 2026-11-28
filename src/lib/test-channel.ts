/** Test helpers that model real acoustic channels on top of the simulator impairments. */
import { fft, nextPowerOfTwo } from "./fft";
import { loopbackImpulseResponse } from "./fixtures/macbook-loopback-ir";

/** Linear convolution via FFT. */
export function convolve(signal: Float32Array, response: Float32Array): Float32Array {
  const length = signal.length + response.length - 1;
  const size = nextPowerOfTwo(length);
  const aRe = new Float64Array(size);
  const aIm = new Float64Array(size);
  const bRe = new Float64Array(size);
  const bIm = new Float64Array(size);
  aRe.set(signal);
  bRe.set(response);
  fft(aRe, aIm);
  fft(bRe, bIm);
  for (let i = 0; i < size; i += 1) {
    const re = aRe[i] * bRe[i] - aIm[i] * bIm[i];
    const im = aRe[i] * bIm[i] + aIm[i] * bRe[i];
    aRe[i] = re;
    aIm[i] = im;
  }
  fft(aRe, aIm, true);
  return Float32Array.from(aRe.subarray(0, length));
}

/** Passes audio through the measured MacBook speaker-to-microphone room response. */
export function throughMeasuredRoom(signal: Float32Array, gain = 0.5): Float32Array {
  const response = loopbackImpulseResponse();
  const output = convolve(signal, response);
  for (let i = 0; i < output.length; i += 1) output[i] *= gain;
  return output;
}

/** Applies a frequency-dependent gain (in dB) to the whole signal. */
export function shapeSpectrum(signal: Float32Array, sampleRate: number, gainDb: (hz: number) => number): Float32Array {
  const size = nextPowerOfTwo(signal.length);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  re.set(signal);
  fft(re, im);
  for (let k = 0; k <= size / 2; k += 1) {
    const gain = 10 ** (gainDb((k * sampleRate) / size) / 20);
    re[k] *= gain;
    im[k] *= gain;
    if (k > 0 && k < size / 2) {
      re[size - k] *= gain;
      im[size - k] *= gain;
    }
  }
  fft(re, im, true);
  return Float32Array.from(re.subarray(0, signal.length));
}

/** Concatenates signals with silence between them. */
export function sequence(sampleRate: number, parts: Array<Float32Array | number>): Float32Array {
  const arrays = parts.map((part) => (typeof part === "number" ? new Float32Array(Math.round(sampleRate * part)) : part));
  const output = new Float32Array(arrays.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of arrays) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
