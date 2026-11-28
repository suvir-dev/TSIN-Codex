import { describe, expect, it } from "vitest";
import { impairSamples } from "./channel";
import { BandAnalyzer, LEVEL_FRAME_MS, ReceptionMonitor } from "./signal";
import type { BandFrame, ReceptionFeedback } from "./signal";
import { GGWAVE_SAMPLE_RATE, ULTRASOUND_BAND_START_HZ, WaveReceiver, encodeToWaveform, snapBandStart } from "./wave";
import { sequence, throughMeasuredRoom } from "./test-channel";

const SR = GGWAVE_SAMPLE_RATE;
const frames = (ms: number) => Math.round(ms / LEVEL_FRAME_MS);
/** Frames at a steady level; tonality 0.5 is noise-like, 0.95 is Chirp-like. */
const steady = (levelDb: number, ms: number, tonality = 0.5): BandFrame[] =>
  Array.from({ length: frames(ms) }, () => ({ levelDb, tonality }));
const types = (feedback: ReceptionFeedback[]) => feedback.map((item) => item.type);
const verdicts = (feedback: ReceptionFeedback[]) =>
  feedback.flatMap((item) => (item.type === "undecoded" ? [item.verdict] : []));

/** Feeds a monitor a background, a sound, and enough quiet to report it. */
function hear(sound: BandFrame[], background = -60): ReceptionFeedback[] {
  const monitor = new ReceptionMonitor();
  return [
    ...monitor.pushFrames(steady(background, 1_000)),
    ...monitor.pushFrames(sound),
    ...monitor.pushFrames(steady(background, 3_000)),
  ];
}

/** Runs audio through a real receiver and the monitor, the way the app does while listening. */
async function listen(audio: Float32Array, bandStartHz?: number, { stopRightAway = false } = {}) {
  const receiver = await WaveReceiver.create(SR, bandStartHz);
  const monitor = new ReceptionMonitor();
  const feedback: ReceptionFeedback[] = [];
  const messages: string[] = [];
  receiver.takeBandFrames();
  // A real capture starts with a moment of digital silence.
  const startup = Math.round(SR * 0.2);
  // Keep listening a while after the audio, unless the test stops mid-sound.
  const tail = stopRightAway ? new Float32Array(0) : impairSamples(new Float32Array(SR * 2.5), SR, { noiseAmplitude: 0.002, seed: 99 });
  const all = new Float32Array(startup + audio.length + tail.length);
  all.set(audio, startup);
  all.set(tail, startup + audio.length);
  try {
    for (let offset = 0; offset < all.length; offset += 1024) {
      const events = receiver.push(all.subarray(offset, offset + 1024));
      feedback.push(...monitor.pushFrames(receiver.takeBandFrames()));
      for (const event of events) {
        if (event.type === "message") {
          messages.push(event.text);
          feedback.push(...monitor.noteMessage());
        } else {
          feedback.push(...monitor.noteDamaged());
        }
      }
    }
  } finally {
    receiver.close();
  }
  feedback.push(...monitor.flush());
  return { feedback, messages };
}

/** A quiet room: low background noise around the given parts. */
function inRoom(parts: Array<Float32Array | number>, noise = 0.002, seed = 5): Float32Array {
  return impairSamples(sequence(SR, parts), SR, { noiseAmplitude: noise, seed });
}

/** A buzzy synthetic voice: many harmonics, vibrato, and syllable-like swells. */
function voice(seconds: number, amplitude = 0.1): Float32Array {
  const out = new Float32Array(Math.round(SR * seconds));
  let phase = 0;
  for (let i = 0; i < out.length; i += 1) {
    phase += (2 * Math.PI * 140 * (1 + 0.08 * Math.sin((2 * Math.PI * 3 * i) / SR))) / SR;
    let value = 0;
    for (let h = 1; h <= 50; h += 1) value += Math.sin(h * phase) / h;
    out[i] = value * amplitude * (0.6 + 0.4 * Math.sin((2 * Math.PI * 4 * i) / SR));
  }
  return out;
}

describe("band analyzer", () => {
  it("measures level and tells pure tones from noise", () => {
    const analyzer = new BandAnalyzer();
    const tone = Float32Array.from({ length: 1024 * 4 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 3_000 * i) / SR));
    analyzer.push(tone);
    const [toneFrame] = analyzer.take().slice(-1);
    // A 0.1-amplitude sine has a mean square of 0.005, about −23 dBFS.
    expect(toneFrame.levelDb).toBeCloseTo(-23, 0);
    expect(toneFrame.tonality).toBeGreaterThan(0.95);

    analyzer.push(impairSamples(new Float32Array(1024 * 4), SR, { noiseAmplitude: 0.2, seed: 1 }));
    expect(analyzer.take().every((frame) => frame.tonality < 0.7)).toBe(true);
  });
});

describe("reception monitor", () => {
  it("reports a Chirp-like sound that ends without a message, after a grace period", () => {
    const monitor = new ReceptionMonitor();
    expect(monitor.pushFrames(steady(-60, 1_000))).toEqual([]);
    expect(monitor.pushFrames(steady(-52, 2_000, 0.95))).toEqual([{ type: "hearing", snrDb: 8, chirpLike: null }]);
    expect(types(monitor.pushFrames(steady(-60, 1_000)))).toEqual(["quiet"]);
    const later = monitor.pushFrames(steady(-60, 1_500));
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ type: "undecoded", verdict: "weak", snrDb: 8, chirpShare: 1 });
    expect((later[0] as { durationMs: number }).durationMs).toBeGreaterThan(1_800);
  });

  it("names the cause from the measurements", () => {
    expect(verdicts(hear(steady(-35, 2_000)))).toEqual(["not-chirp"]);
    expect(verdicts(hear(steady(-35, 800, 0.95)))).toEqual(["partial"]);
    expect(verdicts(hear(steady(-50, 2_000, 0.95)))).toEqual(["weak"]);
    expect(verdicts(hear(steady(-45, 2_000, 0.95)))).toEqual(["marginal"]);
    expect(verdicts(hear(steady(-30, 2_000, 0.95)))).toEqual(["garbled"]);
  });

  it("catches Chirp tones too faint to stand out by loudness alone", () => {
    // 5 dB above the background: plain sound this quiet is ignored, tones are not.
    expect(hear(steady(-55, 2_000))).toEqual([]);
    expect(verdicts(hear(steady(-55, 2_000, 0.95)))).toEqual(["weak"]);
  });

  it("says nothing more once the sound turns out to be a message", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushFrames(steady(-60, 1_000));
    monitor.pushFrames(steady(-35, 2_000, 0.95));
    monitor.pushFrames(steady(-60, 600));
    expect(types(monitor.noteMessage())).toEqual(["quiet"]);
    expect(monitor.pushFrames(steady(-60, 3_000))).toEqual([]);
  });

  it("calls a sound damaged when the decoder rejected it", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushFrames(steady(-60, 1_000));
    monitor.pushFrames(steady(-35, 2_000, 0.95));
    expect(monitor.noteDamaged()).toEqual([]);
    expect(verdicts(monitor.pushFrames(steady(-60, 3_000)))).toEqual(["damaged"]);
  });

  it("reports a damaged message even when it was too quiet to notice", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushFrames(steady(-60, 1_000));
    expect(monitor.noteDamaged()).toEqual([expect.objectContaining({ type: "undecoded", verdict: "damaged", durationMs: 0 })]);
  });

  it("ignores short bursts and slow changes in the room", () => {
    const monitor = new ReceptionMonitor();
    const feedback = [
      ...monitor.pushFrames(steady(-60, 1_000)),
      ...monitor.pushFrames(steady(-30, 150)),
      ...monitor.pushFrames(steady(-60, 3_000)),
      // The room slowly gets 12 dB louder.
      ...monitor.pushFrames(Array.from({ length: frames(20_000) }, (_, i) => ({ levelDb: -60 + (12 * i) / frames(20_000), tonality: 0.5 }))),
    ];
    expect(feedback).toEqual([]);
  });

  it("does not report a short sound as a failed message", () => {
    expect(types(hear(steady(-30, 400)))).toEqual(["hearing", "quiet"]);
  });

  it("ignores the silence a microphone starts with", () => {
    const monitor = new ReceptionMonitor();
    const feedback = [...monitor.pushFrames(steady(-120, 300)), ...monitor.pushFrames(steady(-55, 5_000))];
    expect(feedback).toEqual([]);
  });

  it("treats a lasting rise in background noise as the new background, not a failed message", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushFrames(steady(-60, 1_000));
    const feedback = [...monitor.pushFrames(steady(-40, 25_000)), ...monitor.pushFrames(steady(-40, 5_000))];
    expect(types(feedback)).toEqual(["hearing", "quiet"]);
  });

  it("reports Chirp tones still going when listening stops as a missed end", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushFrames(steady(-60, 1_000));
    monitor.pushFrames(steady(-35, 1_500, 0.95));
    expect(monitor.flush()).toEqual([expect.objectContaining({ type: "undecoded", verdict: "partial", missed: "end" })]);
  });

  it("reports Chirp tones already playing when listening starts as a missed start", () => {
    const monitor = new ReceptionMonitor();
    const feedback = [...monitor.pushFrames(steady(-35, 2_000, 0.95)), ...monitor.pushFrames(steady(-60, 3_000))];
    expect(types(feedback)).toEqual(["hearing", "quiet", "undecoded"]);
    expect(feedback.at(-1)).toMatchObject({ verdict: "partial", missed: "start" });
    // The quiet afterwards becomes the background.
    expect(monitor.pushFrames(steady(-58, 3_000))).toEqual([]);
  });

  it("shows live numbers while a sound is arriving, judging Chirp after a second", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushFrames(steady(-60, 1_000));
    monitor.pushFrames(steady(-40, 500, 0.95));
    expect(monitor.meter()).toMatchObject({ active: true, snrDb: 20, chirpLike: null });
    monitor.pushFrames(steady(-40, 800, 0.95));
    expect(monitor.meter()).toMatchObject({ active: true, snrDb: 20, chirpLike: true });
  });
});

describe("reception feedback from a real receiver", () => {
  it("shows a clean message as heard, then decoded, with no failure report", async () => {
    const { feedback, messages } = await listen(inRoom([1, await encodeToWaveform("hello there"), 0.5]));
    expect(messages).toEqual(["hello there"]);
    expect(feedback[0]).toMatchObject({ type: "hearing" });
    expect(types(feedback)).not.toContain("undecoded");
  });

  it("explains listening that started after the message began", async () => {
    const message = await encodeToWaveform("this one started before the receiver");
    const { feedback, messages } = await listen(inRoom([message.slice(Math.round(message.length * 0.3)), 1]));
    expect(messages).toEqual([]);
    expect(feedback.find((item) => item.type === "undecoded")).toMatchObject({ verdict: "partial", missed: "start" });
  });

  it("explains listening that stopped before the message finished", async () => {
    const message = await encodeToWaveform("this one is still playing when listening stops");
    const { feedback, messages } = await listen(inRoom([1, message.slice(0, Math.round(message.length * 0.6))]), undefined, { stopRightAway: true });
    expect(messages).toEqual([]);
    expect(feedback.find((item) => item.type === "undecoded")).toMatchObject({ verdict: "partial", missed: "end" });
  });

  it("explains Chirp tones that arrive too faint to decode, with the measured margin", async () => {
    // 12 kHz through the measured MacBook room, with hiss: the tones arrive but don't decode.
    const band = snapBandStart(12_000);
    const received = throughMeasuredRoom(await encodeToWaveform("meet at the door in 5 minutes", undefined, band));
    const peak = received.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    const { feedback, messages } = await listen(inRoom([1, received, 0.5], 0.3 * peak), band);
    expect(messages).toEqual([]);
    const report = feedback.find((item) => item.type === "undecoded");
    expect(report).toMatchObject({ verdict: "weak" });
    expect((report as { snrDb: number }).snrDb).toBeLessThan(12);
    expect((report as { chirpShare: number }).chirpShare).toBeGreaterThan(0.4);
  });

  it("recognises talking as not Chirp", async () => {
    const { feedback } = await listen(inRoom([1, voice(3), 0.5]));
    expect(feedback[0]).toMatchObject({ type: "hearing" });
    expect(verdicts(feedback)).toEqual(["not-chirp"]);
  });

  it("stays quiet for steady background noise", async () => {
    const noise = impairSamples(new Float32Array(SR * 6), SR, { noiseAmplitude: 0.2, seed: 4 });
    expect((await listen(noise)).feedback).toEqual([]);
  });

  it("does not react to a message on a different band", async () => {
    const { feedback } = await listen(inRoom([1, await encodeToWaveform("elsewhere", undefined, 12_000), 0.5]), 6_000);
    expect(feedback).toEqual([]);
  });

  it("notices sound on the ultrasound band", async () => {
    const { feedback, messages } = await listen(
      inRoom([1, await encodeToWaveform("high up", undefined, ULTRASOUND_BAND_START_HZ), 0.5]),
      ULTRASOUND_BAND_START_HZ,
    );
    expect(messages).toEqual(["high up"]);
    expect(feedback[0]).toMatchObject({ type: "hearing" });
    expect(types(feedback)).not.toContain("undecoded");
  });
});
