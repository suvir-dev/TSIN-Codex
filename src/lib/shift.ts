/**
 * Streaming single-sideband frequency shifter.
 *
 * A complex FIR band-pass keeps only the positive-frequency band of interest
 * (making the signal analytic), a complex oscillator moves it by `shiftHz`,
 * and twice the real part is the shifted real signal. Unlike plain mixing with
 * a cosine, this produces no mirror images, so a band can be moved anywhere
 * without folding other sound on top of it.
 */
export class FrequencyShifter {
  private readonly tapsRe: Float64Array;
  private readonly tapsIm: Float64Array;
  /** Input history stored twice so each output reads one contiguous window. */
  private readonly history: Float64Array;
  private readonly length: number;
  private index = 0;
  private phase = 0;
  private readonly phaseStep: number;

  /**
   * @param passLowHz lowest frequency to keep (input side)
   * @param passHighHz highest frequency to keep (input side)
   * @param shiftHz amount to move the kept band; negative moves it down
   * @param taps odd FIR length; 255 gives roughly a 1 kHz transition at 48 kHz
   */
  constructor(sampleRate: number, passLowHz: number, passHighHz: number, shiftHz: number, taps = 255) {
    if (!(sampleRate > 0) || !(passHighHz > passLowHz) || passLowHz < 0 || passHighHz >= sampleRate / 2) {
      throw new RangeError("The shifter's pass band must lie between 0 Hz and half the sample rate.");
    }
    if (taps % 2 === 0 || taps < 31) throw new RangeError("The shifter needs an odd number of taps (at least 31).");
    this.length = taps;
    this.tapsRe = new Float64Array(taps);
    this.tapsIm = new Float64Array(taps);
    this.history = new Float64Array(taps * 2);
    this.phaseStep = (2 * Math.PI * shiftHz) / sampleRate;

    // Low-pass prototype (Blackman-windowed sinc) with half the pass-band width,
    // modulated up to the band's centre to make a complex band-pass.
    const halfWidth = (passHighHz - passLowHz) / 2;
    const centre = (passLowHz + passHighHz) / 2;
    const middle = (taps - 1) / 2;
    let sum = 0;
    const prototype = new Float64Array(taps);
    for (let n = 0; n < taps; n += 1) {
      const t = n - middle;
      const sinc = t === 0 ? (2 * halfWidth) / sampleRate : Math.sin((2 * Math.PI * halfWidth * t) / sampleRate) / (Math.PI * t);
      const window = 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * n) / (taps - 1));
      prototype[n] = sinc * window;
      sum += prototype[n];
    }
    for (let n = 0; n < taps; n += 1) {
      const angle = (2 * Math.PI * centre * (n - middle)) / sampleRate;
      this.tapsRe[n] = (prototype[n] / sum) * Math.cos(angle);
      this.tapsIm[n] = (prototype[n] / sum) * Math.sin(angle);
    }
  }

  /** Samples of delay the filter adds (constant for every frequency). */
  get delay(): number {
    return (this.length - 1) / 2;
  }

  process(input: Float32Array): Float32Array {
    const output = new Float32Array(input.length);
    const { tapsRe, tapsIm, history, length } = this;
    for (let i = 0; i < input.length; i += 1) {
      this.index = this.index === 0 ? length - 1 : this.index - 1;
      history[this.index] = input[i];
      history[this.index + length] = input[i];
      // history[index + n] is the input from n samples ago.
      let re = 0;
      let im = 0;
      for (let n = 0; n < length; n += 1) {
        const value = history[this.index + n];
        re += tapsRe[n] * value;
        im += tapsIm[n] * value;
      }
      const cos = Math.cos(this.phase);
      const sin = Math.sin(this.phase);
      output[i] = 2 * (re * cos - im * sin);
      this.phase += this.phaseStep;
      if (this.phase > Math.PI) this.phase -= 2 * Math.PI;
      else if (this.phase < -Math.PI) this.phase += 2 * Math.PI;
    }
    return output;
  }
}
