/** In-place iterative radix-2 complex FFT used by the chirp detector and channel estimate. */

interface FftTables {
  cos: Float64Array;
  sin: Float64Array;
  reversed: Uint32Array;
}

const tableCache = new Map<number, FftTables>();

function tablesFor(size: number): FftTables {
  const cached = tableCache.get(size);
  if (cached) return cached;
  if (size < 2 || (size & (size - 1)) !== 0) throw new RangeError("FFT size must be a power of two.");
  const half = size >> 1;
  const cos = new Float64Array(half);
  const sin = new Float64Array(half);
  for (let k = 0; k < half; k += 1) {
    cos[k] = Math.cos((2 * Math.PI * k) / size);
    sin[k] = Math.sin((2 * Math.PI * k) / size);
  }
  const bits = Math.log2(size);
  const reversed = new Uint32Array(size);
  for (let i = 0; i < size; i += 1) {
    let value = 0;
    for (let bit = 0; bit < bits; bit += 1) value = (value << 1) | ((i >>> bit) & 1);
    reversed[i] = value;
  }
  const tables = { cos, sin, reversed };
  tableCache.set(size, tables);
  return tables;
}

/**
 * Transforms `real` + i·`imag` in place. The forward transform uses e^(-2πikn/N);
 * the inverse uses e^(+2πikn/N) and divides by N.
 */
export function fft(real: Float64Array, imag: Float64Array, inverse = false): void {
  const size = real.length;
  if (imag.length !== size) throw new RangeError("FFT real and imaginary parts must have equal length.");
  const { cos, sin, reversed } = tablesFor(size);
  for (let i = 0; i < size; i += 1) {
    const j = reversed[i];
    if (j > i) {
      const r = real[i];
      real[i] = real[j];
      real[j] = r;
      const m = imag[i];
      imag[i] = imag[j];
      imag[j] = m;
    }
  }
  const direction = inverse ? -1 : 1;
  for (let span = 2; span <= size; span <<= 1) {
    const half = span >> 1;
    const step = size / span;
    for (let start = 0; start < size; start += span) {
      for (let k = 0; k < half; k += 1) {
        const c = cos[k * step];
        const s = sin[k * step] * direction;
        const a = start + k;
        const b = a + half;
        // (real[b] + i·imag[b]) · (c − i·s)
        const tr = real[b] * c + imag[b] * s;
        const ti = imag[b] * c - real[b] * s;
        real[b] = real[a] - tr;
        imag[b] = imag[a] - ti;
        real[a] += tr;
        imag[a] += ti;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < size; i += 1) {
      real[i] /= size;
      imag[i] /= size;
    }
  }
}

export function nextPowerOfTwo(value: number): number {
  let size = 1;
  while (size < value) size <<= 1;
  return size;
}
