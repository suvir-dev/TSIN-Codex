/**
 * Chirp's acoustic layer: ggwave (github.com/ggerganov/ggwave)
 * turns text into tones and tones back into text. ggwave adds its own start and
 * end markers, multi-frequency FSK, and Reed–Solomon error correction; Chirp
 * sends the UTF-8 message bytes as the ggwave payload, so other ggwave apps
 * using the same protocol can exchange messages with it.
 *
 * Two ggwave quirks shape this wrapper:
 * - decode() must be fed whole 1024-sample frames at 48 kHz. Partial frames
 *   silently corrupt its state, and other sample rates decode unreliably, so
 *   input is resampled to 48 kHz and re-framed here.
 * - encode()/decode() return views of module memory that the next call
 *   overwrites, so results are copied immediately.
 * - Even on clean audio, ggwave misses some messages at particular frame
 *   alignments, so two decoders run 128 samples apart and their results are
 *   merged.
 */

import type { GgwaveModule } from "ggwave";
import { ProtocolError, decodePayload, encodeMessage, encodePayload } from "./protocol";
import { FrequencyShifter } from "./shift";
import { BandAnalyzer } from "./signal";
import type { BandFrame } from "./signal";

export const GGWAVE_SAMPLE_RATE = 48_000;
export const GGWAVE_FRAME_SAMPLES = 1024;
const PADDING_MS = 100;

export type WaveProtocol =
  | "audible-normal"
  | "audible-fast"
  | "audible-fastest"
  | "ultrasound-normal"
  | "ultrasound-fast"
  | "ultrasound-fastest";

const PROTOCOL_IDS: Record<WaveProtocol, string> = {
  "audible-normal": "GGWAVE_PROTOCOL_AUDIBLE_NORMAL",
  "audible-fast": "GGWAVE_PROTOCOL_AUDIBLE_FAST",
  "audible-fastest": "GGWAVE_PROTOCOL_AUDIBLE_FASTEST",
  "ultrasound-normal": "GGWAVE_PROTOCOL_ULTRASOUND_NORMAL",
  "ultrasound-fast": "GGWAVE_PROTOCOL_ULTRASOUND_FAST",
  "ultrasound-fastest": "GGWAVE_PROTOCOL_ULTRASOUND_FASTEST",
};

export interface WaveProfile {
  /** ggwave transmission protocol. Receivers detect every protocol automatically. */
  protocol: WaveProtocol;
  /** ggwave volume, 1–100; peak amplitude is roughly volume / 100. */
  volume: number;
}

/**
 * Audible "normal" was the most robust ggwave protocol on real MacBook
 * speaker-to-microphone recordings (echo, notches, clipping, and noise), at the
 * cost of speed: about 7 s for 71 bytes versus 5 s with "fast".
 */
export const DEFAULT_WAVE_PROFILE: Readonly<WaveProfile> = Object.freeze({
  protocol: "audible-normal",
  volume: 80,
});

// ---------------------------------------------------------------------------
// Frequency bands
//
// ggwave's audible protocols put their tones at 1875–6187.5 Hz. To use any
// other band (including near-ultrasound), the sender frequency-shifts that
// waveform up and the receiver shifts the chosen band back down before ggwave
// decodes it. Both devices must use the same band.
// ---------------------------------------------------------------------------

/** ggwave's frequency bin at 48 kHz with 1024-sample frames. */
export const GGWAVE_BIN_HZ = GGWAVE_SAMPLE_RATE / GGWAVE_FRAME_SAMPLES;
export const AUDIBLE_BAND_START_HZ = 1_875;
/** Width of the tone band (1875–6187.5 Hz for the audible protocols). */
export const BAND_WIDTH_HZ = 4_312.5;
/** ggwave's own ultrasound band starts here; the Ultrasound preset uses it. */
export const ULTRASOUND_BAND_START_HZ = 15_000;
/** Highest start that keeps the band (and filter margins) under 22.5 kHz. */
export const MAX_BAND_START_HZ = 17_500;
const BAND_MARGIN_HZ = 700;

/** Snaps a requested band start to ggwave's frequency grid, within the supported range. */
export function snapBandStart(startHz: number): number {
  if (!Number.isFinite(startHz)) {
    throw new ProtocolError("invalid-profile", "Choose a frequency band.");
  }
  const clamped = Math.min(MAX_BAND_START_HZ, Math.max(AUDIBLE_BAND_START_HZ, startHz));
  const bins = Math.round((clamped - AUDIBLE_BAND_START_HZ) / GGWAVE_BIN_HZ);
  return Math.min(MAX_BAND_START_HZ, AUDIBLE_BAND_START_HZ + bins * GGWAVE_BIN_HZ);
}

/** Lowest and highest tone frequency for a band start. */
export function bandRange(startHz: number): { low: number; high: number } {
  const low = snapBandStart(startHz);
  return { low, high: low + BAND_WIDTH_HZ };
}

function bandShift(startHz: number): number {
  return snapBandStart(startHz) - AUDIBLE_BAND_START_HZ;
}

export function validateWaveProfile(profile: WaveProfile): void {
  if (!profile || !(profile.protocol in PROTOCOL_IDS)) {
    throw new ProtocolError("invalid-profile", "Choose a supported ggwave protocol.");
  }
  if (!Number.isInteger(profile.volume) || profile.volume < 1 || profile.volume > 100) {
    throw new ProtocolError("invalid-profile", "The ggwave volume must be a whole number from 1 to 100.");
  }
}

let modulePromise: Promise<GgwaveModule> | null = null;

/** Loads the ggwave WebAssembly module once, with its debug printing silenced. */
export function loadGgwave(): Promise<GgwaveModule> {
  modulePromise ??= import("ggwave")
    .then(async ({ default: factory }) => {
      const module = await factory({ print: () => undefined, printErr: () => undefined });
      module.disableLog();
      return module;
    })
    .catch((error: unknown) => {
      modulePromise = null;
      throw new ProtocolError(
        "codec-unavailable",
        `The ggwave audio codec could not be loaded${error instanceof Error ? `: ${error.message}` : "."}`,
      );
    });
  return modulePromise;
}

function createInstance(module: GgwaveModule): number {
  const parameters = module.getDefaultParameters();
  parameters.sampleRateInp = GGWAVE_SAMPLE_RATE;
  parameters.sampleRateOut = GGWAVE_SAMPLE_RATE;
  const instance = module.init(parameters);
  if (instance < 0) {
    throw new ProtocolError("codec-unavailable", "Too many ggwave sessions are open. Stop listening and try again.");
  }
  return instance;
}

/**
 * Encodes text as mono float PCM at 48 kHz, with 100 ms of silence on each
 * side, in the band starting at `bandStartHz` (default: ggwave's audible band).
 */
export async function encodeToWaveform(
  text: string,
  profile: WaveProfile = DEFAULT_WAVE_PROFILE,
  bandStartHz: number = AUDIBLE_BAND_START_HZ,
): Promise<Float32Array> {
  checkProfileForBand(profile, bandStartHz);
  return payloadToWaveform(encodeMessage(text), profile, bandStartHz);
}

/**
 * Encodes binary data (1–128 bytes starting with 0xF5, such as an agreement
 * message) the same way as text.
 */
export async function encodeBytesToWaveform(
  bytes: Uint8Array,
  profile: WaveProfile = DEFAULT_WAVE_PROFILE,
  bandStartHz: number = AUDIBLE_BAND_START_HZ,
): Promise<Float32Array> {
  checkProfileForBand(profile, bandStartHz);
  return payloadToWaveform(encodePayload(bytes), profile, bandStartHz);
}

function checkProfileForBand(profile: WaveProfile, bandStartHz: number): void {
  validateWaveProfile(profile);
  if (bandShift(bandStartHz) !== 0 && !profile.protocol.startsWith("audible")) {
    throw new ProtocolError("invalid-profile", "Only ggwave's audible protocols can be moved to another band.");
  }
}

async function payloadToWaveform(payload: Uint8Array, profile: WaveProfile, bandStartHz: number): Promise<Float32Array> {
  const shift = bandShift(bandStartHz);
  const module = await loadGgwave();
  const encoder = createInstance(module);
  let tones: Float32Array;
  try {
    const view = module.encode(encoder, payload, module.ProtocolId[PROTOCOL_IDS[profile.protocol]], profile.volume);
    if (view.byteLength === 0 || view.byteLength % 4 !== 0) {
      throw new ProtocolError("codec-unavailable", "ggwave could not encode this message.");
    }
    tones = new Float32Array(new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice().buffer);
  } finally {
    module.free(encoder);
  }
  if (shift !== 0) {
    const shifter = new FrequencyShifter(
      GGWAVE_SAMPLE_RATE,
      AUDIBLE_BAND_START_HZ - BAND_MARGIN_HZ,
      AUDIBLE_BAND_START_HZ + BAND_WIDTH_HZ + BAND_MARGIN_HZ,
      shift,
    );
    // Feed extra silence so the filter's delay does not cut off the end.
    const flushed = new Float32Array(tones.length + shifter.delay * 2);
    flushed.set(tones);
    tones = shifter.process(flushed);
  }
  const padding = Math.round((GGWAVE_SAMPLE_RATE * PADDING_MS) / 1000);
  const output = new Float32Array(tones.length + padding * 2);
  output.set(tones, padding);
  return output;
}

/** Streaming linear-interpolation resampler, used when capture cannot run at 48 kHz. */
export class LinearResampler {
  private readonly step: number;
  /** Read position relative to the start of the next input chunk; −1..0 is between chunks. */
  private position = 0;
  private previous = 0;
  private started = false;

  constructor(inputRate: number, outputRate: number) {
    if (!(inputRate > 0) || !(outputRate > 0)) throw new RangeError("Sample rates must be positive.");
    this.step = inputRate / outputRate;
  }

  process(input: Float32Array): Float32Array {
    if (input.length === 0) return new Float32Array(0);
    if (!this.started) {
      this.started = true;
      this.position = 0;
    }
    const output: number[] = [];
    while (this.position < input.length - 1) {
      let value: number;
      if (this.position < 0) {
        value = this.previous + (input[0] - this.previous) * (this.position + 1);
      } else {
        const index = Math.floor(this.position);
        const fraction = this.position - index;
        value = input[index] + (input[index + 1] - input[index]) * fraction;
      }
      output.push(value);
      this.position += this.step;
    }
    this.position -= input.length;
    this.previous = input[input.length - 1];
    return Float32Array.from(output);
  }
}

export type WaveEvent =
  | { type: "message"; text: string }
  /** Binary data starting with 0xF5, such as an agreement message. */
  | { type: "data"; bytes: Uint8Array }
  | { type: "error"; code: ProtocolError["code"]; message: string };

/** Identifies a decoded message for de-duplication across the two decoders. */
function messageKey(event: Extract<WaveEvent, { type: "message" | "data" }>): string {
  if (event.type === "message") return `t:${event.text}`;
  return `d:${Array.from(event.bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Feeds one ggwave instance exact 1024-sample frames, starting after
 * `leadingSilence` samples of zeros, and returns decoded payloads with the
 * stream position (in 48 kHz samples) at which each was found.
 */
class FrameFeeder {
  private buffer = new Float32Array(GGWAVE_FRAME_SAMPLES * 8);
  private length = 0;
  /** Stream samples handed to ggwave so far, excluding the leading silence. */
  private position: number;

  constructor(
    private readonly module: GgwaveModule,
    private readonly instance: number,
    leadingSilence: number,
  ) {
    this.length = leadingSilence;
    this.position = -leadingSilence;
  }

  feed(samples: Float32Array): Array<{ payload: Uint8Array; at: number }> {
    if (this.length + samples.length > this.buffer.length) {
      const grown = new Float32Array(Math.max(this.buffer.length * 2, this.length + samples.length));
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
    }
    this.buffer.set(samples, this.length);
    this.length += samples.length;
    const found: Array<{ payload: Uint8Array; at: number }> = [];
    let offset = 0;
    while (this.length - offset >= GGWAVE_FRAME_SAMPLES) {
      const frame = this.buffer.slice(offset, offset + GGWAVE_FRAME_SAMPLES);
      offset += GGWAVE_FRAME_SAMPLES;
      this.position += GGWAVE_FRAME_SAMPLES;
      const result = this.module.decode(this.instance, new Int8Array(frame.buffer));
      if (result.byteLength > 0) {
        found.push({ payload: new Uint8Array(result.buffer, result.byteOffset, result.byteLength).slice(), at: this.position });
      }
    }
    this.buffer.copyWithin(0, offset, this.length);
    this.length -= offset;
    return found;
  }

  free(): void {
    this.module.free(this.instance);
  }
}

/** ggwave misses some clean messages at certain frame alignments; a second decoder offset by this avoids them. */
const SECOND_DECODER_OFFSET = 128;
/** Reports of the same message from both decoders within this window are merged. */
const DUPLICATE_WINDOW = GGWAVE_SAMPLE_RATE / 2;

/**
 * Feed microphone audio as it arrives; returns each message as soon as ggwave
 * has decoded it. Call close() when done to release the ggwave instances.
 */
export class WaveReceiver {
  private feeders: FrameFeeder[];
  private readonly resampler: LinearResampler | null;
  private readonly shifter: FrequencyShifter | null;
  /** 48 kHz samples received so far. */
  private received = 0;
  private recentMessages: Array<{ key: string; at: number }> = [];
  private heldErrors: Array<{ event: WaveEvent; at: number }> = [];
  /** Measures the listening band frame by frame, once someone asks for it. */
  private analyzer: BandAnalyzer | null = null;

  private constructor(module: GgwaveModule, inputSampleRate: number, bandStartHz: number) {
    const first = createInstance(module);
    let second: number;
    try {
      second = createInstance(module);
    } catch (error) {
      module.free(first);
      throw error;
    }
    this.feeders = [new FrameFeeder(module, first, 0), new FrameFeeder(module, second, SECOND_DECODER_OFFSET)];
    this.resampler = inputSampleRate === GGWAVE_SAMPLE_RATE ? null : new LinearResampler(inputSampleRate, GGWAVE_SAMPLE_RATE);
    const shift = bandShift(bandStartHz);
    const { low, high } = bandRange(bandStartHz);
    // Keep only the chosen band and move it down to where ggwave listens.
    this.shifter = shift === 0
      ? null
      : new FrequencyShifter(GGWAVE_SAMPLE_RATE, low - BAND_MARGIN_HZ, high + BAND_MARGIN_HZ, -shift);
  }

  /**
   * Level and tonality of each 1024-sample frame of the listening band
   * received since the last call. Only sound inside the band counts, so
   * talking or noise outside it doesn't register. Measuring starts with the
   * first call.
   */
  takeBandFrames(): BandFrame[] {
    if (!this.analyzer) {
      this.analyzer = new BandAnalyzer();
      return [];
    }
    return this.analyzer.take();
  }

  /** Starts a receiver for audio at `inputSampleRate`, listening in the band starting at `bandStartHz`. */
  static async create(inputSampleRate: number, bandStartHz: number = AUDIBLE_BAND_START_HZ): Promise<WaveReceiver> {
    if (!Number.isFinite(inputSampleRate) || inputSampleRate < 16_000) {
      throw new ProtocolError("invalid-sample-rate", "The microphone sample rate is too low for ggwave.");
    }
    const { high } = bandRange(bandStartHz);
    if (high + BAND_MARGIN_HZ >= Math.min(inputSampleRate, GGWAVE_SAMPLE_RATE) / 2) {
      throw new ProtocolError(
        "invalid-sample-rate",
        `The microphone sample rate (${inputSampleRate} Hz) cannot capture tones up to ${Math.round(high)} Hz.`,
      );
    }
    return new WaveReceiver(await loadGgwave(), inputSampleRate, bandStartHz);
  }

  push(samples: Float32Array): WaveEvent[] {
    if (this.feeders.length === 0 || samples.length === 0) return [];
    const resampled = this.resampler ? this.resampler.process(samples) : samples;
    const input = this.shifter ? this.shifter.process(resampled) : resampled;
    // `input` has the listening band at ggwave's audible tone band, where the analyzer looks.
    this.analyzer?.push(input);
    this.received += input.length;

    const events: WaveEvent[] = [];
    const found = this.feeders.flatMap((feeder) => feeder.feed(input)).sort((a, b) => a.at - b.at);
    for (const { payload, at } of found) {
      let event: WaveEvent;
      try {
        const decoded = decodePayload(payload);
        event = decoded.kind === "text" ? { type: "message", text: decoded.text } : { type: "data", bytes: decoded.bytes };
      } catch (error) {
        if (!(error instanceof ProtocolError)) continue;
        event = { type: "error", code: error.code, message: error.message };
      }
      const near = (other: number) => Math.abs(other - at) < DUPLICATE_WINDOW;
      if (event.type === "message" || event.type === "data") {
        const key = messageKey(event);
        if (this.recentMessages.some((m) => m.key === key && near(m.at))) continue;
        this.recentMessages.push({ key, at });
        // The other decoder's failure report for the same sound is no longer needed.
        this.heldErrors = this.heldErrors.filter((held) => !near(held.at));
        events.push(event);
      } else if (!this.recentMessages.some((m) => near(m.at)) && !this.heldErrors.some((held) => near(held.at))) {
        // Hold failures briefly in case the other decoder succeeds on the same sound.
        this.heldErrors.push({ event, at });
      }
    }
    events.push(...this.releaseErrors(this.received - DUPLICATE_WINDOW));
    this.recentMessages = this.recentMessages.filter((m) => m.at > this.received - DUPLICATE_WINDOW * 2);
    return events;
  }

  private releaseErrors(before: number): WaveEvent[] {
    const ready = this.heldErrors.filter((held) => held.at < before);
    this.heldErrors = this.heldErrors.filter((held) => held.at >= before);
    return ready.map((held) => held.event);
  }

  /** Reports anything still held and releases the ggwave instances. */
  close(): WaveEvent[] {
    const remaining = this.releaseErrors(Number.POSITIVE_INFINITY);
    for (const feeder of this.feeders) feeder.free();
    this.feeders = [];
    return remaining;
  }
}

/** Decodes every message in a complete recording (simulator, tests, and offline analysis). */
export async function receiveAll(
  samples: Float32Array,
  sampleRate: number,
  chunkSize = 1024,
  bandStartHz: number = AUDIBLE_BAND_START_HZ,
): Promise<WaveEvent[]> {
  const receiver = await WaveReceiver.create(sampleRate, bandStartHz);
  try {
    const events: WaveEvent[] = [];
    for (let offset = 0; offset < samples.length; offset += chunkSize) {
      events.push(...receiver.push(samples.subarray(offset, offset + chunkSize)));
    }
    // Trailing silence lets ggwave finish a message that ends right at the end of the recording.
    events.push(...receiver.push(new Float32Array(Math.round(sampleRate * 0.6))));
    events.push(...receiver.close());
    return events;
  } finally {
    receiver.close();
  }
}
