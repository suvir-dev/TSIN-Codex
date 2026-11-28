/**
 * Reception feedback: notices sound in the listening band, tells whether it
 * sounds like Chirp's tones, and explains why it didn't become a message.
 *
 * `BandAnalyzer` measures each 1024-sample frame of the listening band (level
 * and tonality). `ReceptionMonitor` tracks the room's background level from
 * those frames, follows each sound that rises above it, and when a sound ends
 * without a decoded message, reports a concrete diagnosis with numbers.
 */
import { fft } from "./fft";

/** Duration of one frame: 1024 samples at 48 kHz. */
export const LEVEL_FRAME_MS = (1024 / 48_000) * 1000;

/** One analysed 1024-sample frame of the listening band. */
export interface BandFrame {
  /** In-band level, dBFS. */
  levelDb: number;
  /**
   * Share of the band's power in its strongest few frequency bins, 0–1.
   * Chirp's tones are a handful of pure frequencies, so they score high;
   * talking, music and noise spread their power out and score low.
   */
  tonality: number;
}

const FRAME = 1024;
const SAMPLE_RATE = 48_000;
/** ggwave's audible tone band, where every listening band is analysed. */
const BAND_LOW_BIN = Math.round(1_875 / (SAMPLE_RATE / FRAME));
const BAND_HIGH_BIN = Math.round((1_875 + 4_312.5) / (SAMPLE_RATE / FRAME));
const TOP_BINS = 6;

/**
 * Splits audio (48 kHz, with the listening band already moved to ggwave's
 * audible tone band) into 1024-sample frames and measures each one with an
 * FFT. The frame size matches ggwave's, so each tone falls on one bin.
 */
export class BandAnalyzer {
  private readonly buffer = new Float64Array(FRAME);
  private filled = 0;
  private readonly window = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));
  private readonly scale: number;
  private frames: BandFrame[] = [];

  constructor() {
    const windowPower = this.window.reduce((sum, w) => sum + w * w, 0);
    this.scale = 2 / (FRAME * windowPower);
  }

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i += 1) {
      this.buffer[this.filled] = samples[i];
      this.filled += 1;
      if (this.filled === FRAME) {
        this.frames.push(this.analyse());
        this.filled = 0;
      }
    }
  }

  take(): BandFrame[] {
    const frames = this.frames;
    this.frames = [];
    return frames;
  }

  private analyse(): BandFrame {
    const re = new Float64Array(FRAME);
    const im = new Float64Array(FRAME);
    for (let i = 0; i < FRAME; i += 1) re[i] = this.buffer[i] * this.window[i];
    fft(re, im);
    const powers: number[] = [];
    let total = 0;
    for (let k = BAND_LOW_BIN; k <= BAND_HIGH_BIN; k += 1) {
      const power = re[k] * re[k] + im[k] * im[k];
      powers.push(power);
      total += power;
    }
    if (!(total > 0)) return { levelDb: -120, tonality: 0 };
    powers.sort((x, y) => y - x);
    // Each tone spreads over its bin and two neighbours (window leakage), so
    // sum the strongest three bins per expected tone.
    const top = powers.slice(0, TOP_BINS * 3).reduce((sum, p) => sum + p, 0);
    return { levelDb: 10 * Math.log10(Math.max(total * this.scale, 1e-12)), tonality: top / total };
  }
}

// Thresholds below were calibrated by running real ggwave transmissions,
// background noise and a synthetic voice through the receiver.

/** Quietest level counted as sound; below this is treated as silence. */
const MIN_SIGNAL_DB = -80;
/** A frame this tonal looks like Chirp (Chirp: 0.9–1.0; noise and voice: 0.5–0.65). */
const TONAL = 0.75;
/** Untonal sound must rise this far above the background to count. */
const START_ABOVE_FLOOR_DB = 9;
/** Tonal sound counts from this far above the background, catching weak Chirp tones. */
const START_TONAL_ABOVE_FLOOR_DB = 3;
/** A sound ends once it falls under this margin (or under 2 dB while tonal). */
const END_ABOVE_FLOOR_DB = 5;
const START_FRAMES = Math.ceil(250 / LEVEL_FRAME_MS);
const END_FRAMES = Math.ceil(450 / LEVEL_FRAME_MS);
/** Shorter bursts (a clap, a door) are not reported. */
const MIN_REPORT_MS = 600;
/** Time after a sound ends for the decoder to report a message or a damaged one. */
const GRACE_MS = 1_500;
/** Sound that never stops is treated as the new background, not a message. */
const MAX_ACTIVITY_MS = 20_000;
/** Real sound used to learn the background before anything is reported. */
const WARMUP_FRAMES = Math.ceil(500 / LEVEL_FRAME_MS);
const FLOOR_RISE = 0.02;
const FLOOR_FALL = 0.3;
/** A sound counts as Chirp when this share of its frames is tonal. */
const CHIRP_SHARE = 0.4;
/** Below this, ggwave rarely decodes (it managed about +10 dB in clean tests). */
const WEAK_SNR_DB = 12;
/** Between WEAK and this, decoding is hit and miss. */
const MARGINAL_SNR_DB = 20;
/** Shortest message with the default protocol (one character): about 1.46 s. */
const SHORTEST_MESSAGE_MS = 1_450;
/**
 * Frames before calling a sound Chirp or not. Every message opens with a
 * marker that spreads sound across the band, so early frames aren't tonal.
 */
const JUDGE_FRAMES = Math.ceil(1_000 / LEVEL_FRAME_MS);

/**
 * Why a sound didn't become a message:
 * - `not-chirp`: it didn't have Chirp's tones (talking, music, noise).
 * - `damaged`: a whole message arrived but failed its checksum.
 * - `partial`: Chirp tones, but shorter than any complete message.
 * - `weak`: Chirp tones too close to the room's noise.
 * - `marginal`: Chirp tones, loud enough only some of the time.
 * - `garbled`: strong, full-length Chirp tones that still didn't decode.
 */
export type Verdict = "not-chirp" | "damaged" | "partial" | "weak" | "marginal" | "garbled";

/** Numbers about one sound heard in the band. */
export interface SoundReport {
  verdict: Verdict;
  /**
   * For `partial`: which end was missed. "start" means listening began while
   * the sound was already playing; "end" means listening stopped before it
   * finished; null means the sound was simply too short.
   */
  missed: "start" | "end" | null;
  durationMs: number;
  /** Typical level above the room's background, dB. */
  snrDb: number;
  /** Loudest moment above the background, dB. */
  peakSnrDb: number;
  /** Share of the sound that had Chirp-like tones, 0–1. */
  chirpShare: number;
  /** Shortest complete message, for comparison with `durationMs`. */
  shortestMessageMs: number;
}

export type ReceptionFeedback =
  /** Sustained sound in the band: something may be arriving. */
  | { type: "hearing"; snrDb: number; chirpLike: boolean | null }
  /** The sound ended without a message; here is what it was like and why. */
  | ({ type: "undecoded" } & SoundReport)
  /** The sound ended, or turned out to be a decoded message. */
  | { type: "quiet" };

export interface ReceptionMeter {
  /** Latest in-band level, dBFS. */
  levelDb: number;
  /** Estimated background level in the band, dBFS. */
  floorDb: number;
  /** True while following a sound. */
  active: boolean;
  /** Typical level of the current sound above the background, dB (0 when idle). */
  snrDb: number;
  /** Whether the current sound has Chirp's tones; null until there's enough to tell. */
  chirpLike: boolean | null;
}

interface Activity {
  startFrame: number;
  endFrame: number | null;
  decoded: boolean;
  damaged: boolean;
  above: number[];
  tonalFrames: number;
  /** Already playing when listening started. */
  startedBefore: boolean;
}

function chirpLike(activity: Activity): boolean | null {
  if (activity.above.length < JUDGE_FRAMES) return null;
  return activity.tonalFrames / activity.above.length >= CHIRP_SHARE;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export class ReceptionMonitor {
  private frame = 0;
  private floorDb: number | null = null;
  private warmup: BandFrame[] = [];
  private levelDb = -Infinity;
  private candidate: BandFrame[] = [];
  private quietFrames = 0;
  private activity: Activity | null = null;
  /** A sound that ended and is waiting out the grace period. */
  private ending: Activity | null = null;

  constructor(private readonly shortestMessageMs = SHORTEST_MESSAGE_MS) {}

  /** Feeds analysed frames of the band; returns feedback to show. */
  pushFrames(frames: BandFrame[]): ReceptionFeedback[] {
    const feedback: ReceptionFeedback[] = [];
    for (const frame of frames) {
      const levelDb = Number.isFinite(frame.levelDb) ? Math.max(frame.levelDb, -120) : -120;
      this.levelDb = levelDb;
      this.frame += 1;
      this.step(levelDb, frame.tonality, feedback);
    }
    return feedback;
  }

  /** A message was decoded; it belongs to the current or just-ended sound. */
  noteMessage(): ReceptionFeedback[] {
    const target = this.activity ?? this.ending;
    if (!target) return [];
    target.decoded = true;
    if (target === this.ending) this.ending = null;
    return [{ type: "quiet" }];
  }

  /** The decoder heard a transmission but it failed its checks. */
  noteDamaged(): ReceptionFeedback[] {
    const target = this.activity ?? this.ending;
    if (target) {
      target.damaged = true;
      return [];
    }
    // Too quiet for the level detector, but the decoder still caught it.
    return [{
      type: "undecoded",
      verdict: "damaged",
      missed: null,
      durationMs: 0,
      snrDb: 0,
      peakSnrDb: 0,
      chirpShare: 1,
      shortestMessageMs: this.shortestMessageMs,
    }];
  }

  /** Reports a sound that ended without a message, without waiting for the grace period. */
  flush(): ReceptionFeedback[] {
    const feedback: ReceptionFeedback[] = [];
    if (this.activity) {
      this.activity.endFrame = this.frame;
      this.report(this.activity, feedback, true);
      this.activity = null;
    }
    if (this.ending) this.report(this.ending, feedback);
    this.ending = null;
    return feedback;
  }

  meter(): ReceptionMeter {
    const activity = this.activity;
    return {
      levelDb: this.levelDb,
      floorDb: this.floorDb ?? this.levelDb,
      active: activity !== null,
      snrDb: activity ? Math.round(median(activity.above)) : 0,
      chirpLike: activity ? chirpLike(activity) : null,
    };
  }

  private step(level: number, tonality: number, feedback: ReceptionFeedback[]): void {
    if (this.floorDb === null) {
      // Microphones start with digital silence; learn the background from
      // real sound only.
      if (level < MIN_SIGNAL_DB) return;
      this.warmup.push({ levelDb: level, tonality });
      if (this.warmup.length >= WARMUP_FRAMES) {
        const tonalShare = this.warmup.filter((frame) => frame.tonality >= TONAL).length / this.warmup.length;
        if (tonalShare >= 0.5) {
          // Chirp tones were already playing when listening started. Follow
          // them as a sound with an unknown background, and say what happened.
          const start = this.frame - this.warmup.length;
          this.floorDb = Math.min(...this.warmup.map((frame) => frame.levelDb)) - START_ABOVE_FLOOR_DB;
          this.activity = {
            startFrame: start,
            endFrame: null,
            decoded: false,
            damaged: false,
            above: this.warmup.map((frame) => frame.levelDb - (this.floorDb ?? 0)),
            tonalFrames: this.warmup.filter((frame) => frame.tonality >= TONAL).length,
            startedBefore: true,
          };
          feedback.push({ type: "hearing", snrDb: Math.round(median(this.activity.above)), chirpLike: true });
        } else {
          this.floorDb = this.warmup.reduce((sum, frame) => sum + frame.levelDb, 0) / this.warmup.length;
        }
        this.warmup = [];
      }
      return;
    }
    const above = level - this.floorDb;
    const tonal = tonality >= TONAL;

    if (this.activity) {
      const activity = this.activity;
      activity.above.push(above);
      if (tonal) activity.tonalFrames += 1;
      const lasted = (this.frame - activity.startFrame) * LEVEL_FRAME_MS;
      const quiet = above < END_ABOVE_FLOOR_DB && !(tonal && above >= 2);
      this.quietFrames = quiet ? this.quietFrames + 1 : 0;
      if (lasted > MAX_ACTIVITY_MS) {
        // Too long for a message: the room got louder. Make that the background.
        this.floorDb = level;
        this.activity = null;
        this.quietFrames = 0;
        feedback.push({ type: "quiet" });
      } else if (this.quietFrames >= END_FRAMES) {
        // A sound that started before listening had a guessed background;
        // the quiet after it is the real one.
        if (activity.startedBefore) this.floorDb = level;
        // Leave the quiet tail out of the numbers.
        activity.above.splice(activity.above.length - this.quietFrames);
        activity.endFrame = this.frame - this.quietFrames;
        this.ending = activity.decoded ? null : activity;
        this.activity = null;
        this.quietFrames = 0;
        feedback.push({ type: "quiet" });
      }
    } else {
      const loud = level >= MIN_SIGNAL_DB
        && (above >= START_ABOVE_FLOOR_DB || (tonal && above >= START_TONAL_ABOVE_FLOOR_DB));
      this.candidate = loud ? [...this.candidate, { levelDb: above, tonality }] : [];
      // Track the background only while nothing is arriving, so a long
      // transmission does not raise its own threshold.
      const rate = level < this.floorDb ? FLOOR_FALL : loud ? 0 : FLOOR_RISE;
      this.floorDb += (level - this.floorDb) * rate;
      if (this.candidate.length >= START_FRAMES) {
        // A new sound supersedes one still in its grace period.
        if (this.ending) this.report(this.ending, feedback);
        this.ending = null;
        const activity: Activity = {
          startFrame: this.frame - this.candidate.length,
          endFrame: null,
          decoded: false,
          damaged: false,
          above: this.candidate.map((c) => c.levelDb),
          tonalFrames: this.candidate.filter((c) => c.tonality >= TONAL).length,
          startedBefore: false,
        };
        this.activity = activity;
        this.candidate = [];
        feedback.push({ type: "hearing", snrDb: Math.round(median(activity.above)), chirpLike: chirpLike(activity) });
      }
    }

    if (this.ending?.endFrame != null && (this.frame - this.ending.endFrame) * LEVEL_FRAME_MS >= GRACE_MS) {
      this.report(this.ending, feedback);
      this.ending = null;
    }
  }

  private report(activity: Activity, feedback: ReceptionFeedback[], stoppedDuring = false): void {
    if (activity.decoded) return;
    const durationMs = Math.round(((activity.endFrame ?? this.frame) - activity.startFrame) * LEVEL_FRAME_MS);
    if (durationMs < MIN_REPORT_MS && !activity.damaged) return;
    const snrDb = Math.round(median(activity.above));
    const peakSnrDb = Math.round(Math.max(...activity.above, 0));
    const chirpShare = activity.tonalFrames / Math.max(1, activity.above.length);
    let verdict: Verdict;
    let missed: SoundReport["missed"] = null;
    if (activity.damaged) verdict = "damaged";
    else if (chirpShare < CHIRP_SHARE) verdict = "not-chirp";
    else if (activity.startedBefore || stoppedDuring || durationMs < this.shortestMessageMs * 0.85) {
      verdict = "partial";
      missed = activity.startedBefore ? "start" : stoppedDuring ? "end" : null;
    } else if (snrDb < WEAK_SNR_DB) verdict = "weak";
    else if (snrDb < MARGINAL_SNR_DB) verdict = "marginal";
    else verdict = "garbled";
    feedback.push({
      type: "undecoded",
      verdict,
      missed,
      durationMs,
      snrDb,
      peakSnrDb,
      chirpShare: Math.round(chirpShare * 100) / 100,
      shortestMessageMs: this.shortestMessageMs,
    });
  }
}
