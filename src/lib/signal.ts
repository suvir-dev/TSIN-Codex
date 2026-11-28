/**
 * Reception feedback: notices sound in the listening band and reports when it
 * ended without a decoded message, so the receiver can say "heard something,
 * couldn't read it" instead of staying silent.
 *
 * The monitor works on per-frame in-band levels (dBFS) from `WaveReceiver`.
 * It tracks the room's background level in that band and treats sound that
 * stays well above it as a possible transmission.
 */

/** Duration of one level frame: 1024 samples at 48 kHz. */
export const LEVEL_FRAME_MS = (1024 / 48_000) * 1000;

/** Quietest level counted as sound; below this is treated as silence. */
const MIN_SIGNAL_DB = -80;
/** Sound must rise this far above the background to start an activity. */
const START_ABOVE_FLOOR_DB = 9;
/** An activity ends once the level falls back under this margin. */
const END_ABOVE_FLOOR_DB = 5;
const START_FRAMES = Math.ceil(250 / LEVEL_FRAME_MS);
const END_FRAMES = Math.ceil(450 / LEVEL_FRAME_MS);
/** Shorter bursts (a clap, a door) are not reported as failed messages. */
const MIN_REPORT_MS = 600;
/** Time after a sound ends for the decoder to report a message or a damaged one. */
const GRACE_MS = 1_500;
/** Sound that never stops is treated as the new background, not a message. */
const MAX_ACTIVITY_MS = 20_000;
/** Real sound used to learn the background before anything is reported. */
const WARMUP_FRAMES = Math.ceil(500 / LEVEL_FRAME_MS);
/** How quickly the background estimate rises (per frame) when the room gets louder. */
const FLOOR_RISE = 0.02;
/** How quickly it falls when the room gets quieter. */
const FLOOR_FALL = 0.3;

export type ReceptionFeedback =
  /** Sustained sound in the band: something may be arriving. */
  | { type: "hearing"; aboveFloorDb: number }
  /** The sound ended and no message was decoded from it. */
  | { type: "undecoded"; reason: "damaged" | "unreadable"; durationMs: number }
  /** The sound ended, or turned out to be a decoded message. */
  | { type: "quiet" };

export interface ReceptionMeter {
  /** Latest in-band level, dBFS. */
  levelDb: number;
  /** Estimated background level in the band, dBFS. */
  floorDb: number;
  /** True while sound is well above the background. */
  active: boolean;
}

interface Activity {
  startFrame: number;
  endFrame: number | null;
  decoded: boolean;
  damaged: boolean;
}

export class ReceptionMonitor {
  private frame = 0;
  private floorDb: number | null = null;
  private warmup: number[] = [];
  private levelDb = -Infinity;
  private loudFrames = 0;
  private quietFrames = 0;
  private activity: Activity | null = null;
  /** An activity that ended and is waiting out the grace period. */
  private ending: Activity | null = null;

  /** Feeds in-band frame levels (dBFS); returns feedback to show. */
  pushLevels(levels: number[]): ReceptionFeedback[] {
    const feedback: ReceptionFeedback[] = [];
    for (const raw of levels) {
      const level = Number.isFinite(raw) ? Math.max(raw, -120) : -120;
      this.levelDb = level;
      this.frame += 1;
      this.step(level, feedback);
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
    return [{ type: "undecoded", reason: "damaged", durationMs: 0 }];
  }

  /** Reports a sound that ended without a message, without waiting for the grace period. */
  flush(): ReceptionFeedback[] {
    const feedback: ReceptionFeedback[] = [];
    if (this.activity) {
      this.activity.endFrame = this.frame;
      this.ending = this.activity;
      this.activity = null;
    }
    if (this.ending) this.report(this.ending, feedback);
    this.ending = null;
    return feedback;
  }

  meter(): ReceptionMeter {
    return { levelDb: this.levelDb, floorDb: this.floorDb ?? this.levelDb, active: this.activity !== null };
  }

  private step(level: number, feedback: ReceptionFeedback[]): void {
    if (this.floorDb === null) {
      // Microphones start with digital silence; learn the background from
      // real sound only.
      if (level < MIN_SIGNAL_DB) return;
      this.warmup.push(level);
      if (this.warmup.length >= WARMUP_FRAMES) {
        this.floorDb = this.warmup.reduce((sum, value) => sum + value, 0) / this.warmup.length;
        this.warmup = [];
      }
      return;
    }
    const above = level - this.floorDb;

    if (this.activity) {
      const lasted = (this.frame - this.activity.startFrame) * LEVEL_FRAME_MS;
      this.quietFrames = above < END_ABOVE_FLOOR_DB ? this.quietFrames + 1 : 0;
      if (lasted > MAX_ACTIVITY_MS) {
        // Too long for a message: the room got louder. Make that the background.
        this.floorDb = level;
        this.activity = null;
        this.quietFrames = 0;
        feedback.push({ type: "quiet" });
      } else if (this.quietFrames >= END_FRAMES) {
        this.activity.endFrame = this.frame - this.quietFrames;
        this.ending = this.activity.decoded ? null : this.activity;
        this.activity = null;
        this.quietFrames = 0;
        feedback.push({ type: "quiet" });
      }
    } else {
      this.loudFrames = above >= START_ABOVE_FLOOR_DB && level >= MIN_SIGNAL_DB ? this.loudFrames + 1 : 0;
      // Track the background only while nothing is arriving, so a long
      // transmission does not raise its own threshold.
      const rate = level < this.floorDb ? FLOOR_FALL : this.loudFrames > 0 ? 0 : FLOOR_RISE;
      this.floorDb += (level - this.floorDb) * rate;
      if (this.loudFrames >= START_FRAMES) {
        // A new sound supersedes one still in its grace period.
        if (this.ending) this.report(this.ending, feedback);
        this.ending = null;
        this.activity = { startFrame: this.frame - this.loudFrames, endFrame: null, decoded: false, damaged: false };
        this.loudFrames = 0;
        feedback.push({ type: "hearing", aboveFloorDb: Math.round(above) });
      }
    }

    if (this.ending?.endFrame != null && (this.frame - this.ending.endFrame) * LEVEL_FRAME_MS >= GRACE_MS) {
      this.report(this.ending, feedback);
      this.ending = null;
    }
  }

  private report(activity: Activity, feedback: ReceptionFeedback[]): void {
    if (activity.decoded) return;
    const durationMs = Math.round(((activity.endFrame ?? this.frame) - activity.startFrame) * LEVEL_FRAME_MS);
    if (durationMs < MIN_REPORT_MS && !activity.damaged) return;
    feedback.push({ type: "undecoded", reason: activity.damaged ? "damaged" : "unreadable", durationMs });
  }
}
