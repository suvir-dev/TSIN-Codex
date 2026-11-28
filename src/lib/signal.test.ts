import { describe, expect, it } from "vitest";
import { impairSamples } from "./channel";
import { LEVEL_FRAME_MS, ReceptionMonitor } from "./signal";
import type { ReceptionFeedback } from "./signal";
import { GGWAVE_SAMPLE_RATE, ULTRASOUND_BAND_START_HZ, WaveReceiver, encodeToWaveform } from "./wave";
import { sequence } from "./test-channel";

const SR = GGWAVE_SAMPLE_RATE;
const frames = (ms: number) => Math.round(ms / LEVEL_FRAME_MS);
const steady = (db: number, ms: number) => new Array<number>(frames(ms)).fill(db);
const types = (feedback: ReceptionFeedback[]) => feedback.map((item) => item.type);

/** Runs audio through a real receiver and the monitor, the way the app does while listening. */
async function listen(audio: Float32Array, bandStartHz?: number) {
  const receiver = await WaveReceiver.create(SR, bandStartHz);
  const monitor = new ReceptionMonitor();
  const feedback: ReceptionFeedback[] = [];
  const messages: string[] = [];
  receiver.takeBandLevels();
  const tail = new Float32Array(SR * 2.5);
  // A real capture starts with a moment of digital silence.
  const startup = Math.round(SR * 0.2);
  const all = new Float32Array(startup + audio.length + tail.length);
  all.set(audio, startup);
  all.set(impairSamples(tail, SR, { noiseAmplitude: 0.002, seed: 99 }), startup + audio.length);
  try {
    for (let offset = 0; offset < all.length; offset += 1024) {
      const events = receiver.push(all.subarray(offset, offset + 1024));
      feedback.push(...monitor.pushLevels(receiver.takeBandLevels()));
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
function inRoom(parts: Array<Float32Array | number>, seed = 5): Float32Array {
  return impairSamples(sequence(SR, parts), SR, { noiseAmplitude: 0.002, seed });
}

describe("reception monitor", () => {
  it("reports sound that ends without a message, after a grace period", () => {
    const monitor = new ReceptionMonitor();
    expect(types(monitor.pushLevels(steady(-60, 1_000)))).toEqual([]);
    expect(types(monitor.pushLevels(steady(-35, 2_000)))).toEqual(["hearing"]);
    expect(types(monitor.pushLevels(steady(-60, 1_000)))).toEqual(["quiet"]);
    const later = monitor.pushLevels(steady(-60, 1_500));
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ type: "undecoded", reason: "unreadable" });
    expect((later[0] as { durationMs: number }).durationMs).toBeGreaterThan(1_800);
  });

  it("says nothing more once the sound turns out to be a message", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushLevels(steady(-60, 1_000));
    monitor.pushLevels(steady(-35, 2_000));
    monitor.pushLevels(steady(-60, 600));
    expect(types(monitor.noteMessage())).toEqual(["quiet"]);
    expect(monitor.pushLevels(steady(-60, 3_000))).toEqual([]);
  });

  it("calls a sound damaged when the decoder rejected it", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushLevels(steady(-60, 1_000));
    monitor.pushLevels(steady(-35, 2_000));
    expect(monitor.noteDamaged()).toEqual([]);
    const feedback = monitor.pushLevels(steady(-60, 3_000));
    expect(feedback.at(-1)).toMatchObject({ type: "undecoded", reason: "damaged" });
  });

  it("reports a damaged message even when it was too quiet to notice", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushLevels(steady(-60, 1_000));
    expect(monitor.noteDamaged()).toEqual([{ type: "undecoded", reason: "damaged", durationMs: 0 }]);
  });

  it("ignores short bursts and slow changes in the room", () => {
    const monitor = new ReceptionMonitor();
    const feedback = [
      ...monitor.pushLevels(steady(-60, 1_000)),
      ...monitor.pushLevels(steady(-30, 150)),
      ...monitor.pushLevels(steady(-60, 3_000)),
      // The room slowly gets 12 dB louder.
      ...monitor.pushLevels(Array.from({ length: frames(20_000) }, (_, i) => -60 + (12 * i) / frames(20_000))),
    ];
    expect(feedback).toEqual([]);
  });

  it("does not report a short sound as a failed message", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushLevels(steady(-60, 1_000));
    const feedback = [...monitor.pushLevels(steady(-30, 400)), ...monitor.pushLevels(steady(-60, 3_000))];
    expect(types(feedback)).toEqual(["hearing", "quiet"]);
  });

  it("ignores the silence a microphone starts with", () => {
    const monitor = new ReceptionMonitor();
    const feedback = [...monitor.pushLevels(steady(-120, 300)), ...monitor.pushLevels(steady(-55, 5_000))];
    expect(feedback).toEqual([]);
  });

  it("treats a lasting rise in background noise as the new background, not a failed message", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushLevels(steady(-60, 1_000));
    const feedback = [...monitor.pushLevels(steady(-40, 25_000)), ...monitor.pushLevels(steady(-40, 5_000))];
    expect(types(feedback)).toEqual(["hearing", "quiet"]);
  });

  it("reports a sound still going when listening stops", () => {
    const monitor = new ReceptionMonitor();
    monitor.pushLevels(steady(-60, 1_000));
    monitor.pushLevels(steady(-35, 1_500));
    expect(monitor.flush()).toEqual([expect.objectContaining({ type: "undecoded", reason: "unreadable" })]);
  });
});

describe("reception feedback from a real receiver", () => {
  it("shows a clean message as heard, then decoded, with no failure report", async () => {
    const { feedback, messages } = await listen(inRoom([1, await encodeToWaveform("hello there"), 0.5]));
    expect(messages).toEqual(["hello there"]);
    expect(types(feedback)).toContain("hearing");
    expect(types(feedback)).not.toContain("undecoded");
  });

  it("reports a transmission that was cut off before it could be decoded", async () => {
    const message = await encodeToWaveform("this one gets cut off part way through");
    const { feedback, messages } = await listen(inRoom([1, message.slice(0, Math.round(message.length * 0.6)), 0.5]));
    expect(messages).toEqual([]);
    expect(types(feedback)).toEqual(["hearing", "quiet", "undecoded"]);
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
    expect(types(feedback)).toContain("hearing");
    expect(types(feedback)).not.toContain("undecoded");
  });
});
