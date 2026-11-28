import { describe, expect, it } from "vitest";
import type { ReceiverSignal } from "./contracts";
import { describeHearing, describeUndecoded } from "./feedback";

type Undecoded = Extract<ReceiverSignal, { kind: "undecoded" }>;
const report = (overrides: Partial<Undecoded>): Undecoded => ({
  kind: "undecoded",
  verdict: "weak",
  missed: null,
  durationMs: 3_200,
  snrDb: 7,
  peakSnrDb: 11,
  chirpShare: 0.9,
  shortestMessageMs: 1_450,
  ...overrides,
});

describe("receiver feedback text", () => {
  it("gives the measured numbers and a specific fix for faint tones", () => {
    const text = describeUndecoded(report({}), "15.0–19.3 kHz", 15_000);
    expect(text.title).toBe("Chirp tones too faint");
    expect(text.detail).toContain("3.2 s");
    expect(text.detail).toContain("7 dB above the room's noise");
    expect(text.detail).toContain("11 dB at the loudest");
    expect(text.detail).toContain("11–13 kHz");
    expect(text.tone).toBe("error");
  });

  it("only suggests 11–13 kHz when already on a high band", () => {
    expect(describeUndecoded(report({}), "1.9–6.2 kHz", 1_875).detail).not.toContain("11–13 kHz");
  });

  it("tells the user when the sound wasn't Chirp at all", () => {
    const text = describeUndecoded(report({ verdict: "not-chirp", chirpShare: 0.12, snrDb: 18 }), "1.9–6.2 kHz", 1_875);
    expect(text.title).toBe("Heard sound, but not Chirp");
    expect(text.detail).toContain("only 12% of it had Chirp's tones");
    expect(text.tone).toBe("info");
    expect(describeUndecoded(report({ verdict: "not-chirp", chirpShare: 0 }), "x", 1_875).detail).toContain("but none of it had Chirp's tones");
  });

  it("compares a partial transmission with the shortest message", () => {
    const text = describeUndecoded(report({ verdict: "partial", durationMs: 800, snrDb: 25 }), "1.9–6.2 kHz", 1_875);
    expect(text.detail).toContain("0.8 s");
    expect(text.detail).toContain("1.4 s");
    expect(text.detail).toContain("Start listening before");
  });

  it("says which end of a message was missed", () => {
    expect(describeUndecoded(report({ verdict: "partial", missed: "start" }), "x", 1_875).detail).toContain("already playing when listening started");
    expect(describeUndecoded(report({ verdict: "partial", missed: "end" }), "x", 1_875).detail).toContain("Listening stopped while Chirp tones were still arriving");
  });

  it("points at band mismatch, echo or distortion when strong tones fail", () => {
    const text = describeUndecoded(report({ verdict: "garbled", snrDb: 28 }), "12.0–16.3 kHz", 12_000);
    expect(text.detail).toContain('"Tones 12.0–16.3 kHz"');
    expect(text.detail).toContain("echo");
  });

  it("covers every verdict", () => {
    for (const verdict of ["not-chirp", "damaged", "partial", "weak", "marginal", "garbled"] as const) {
      const text = describeUndecoded(report({ verdict }), "1.9–6.2 kHz", 1_875);
      expect(text.title.length).toBeGreaterThan(0);
      expect(text.detail.length).toBeGreaterThan(40);
    }
    expect(describeUndecoded(report({ verdict: "damaged", durationMs: 0 }), "x", 1_875).detail).toContain("too faint to measure");
  });

  it("describes a sound as it arrives", () => {
    expect(describeHearing(14, true, "1.9–6.2 kHz")).toBe(
      "Hearing sound on 1.9–6.2 kHz, 14 dB above the room's noise. It sounds like Chirp tones. Decoding…",
    );
    expect(describeHearing(9, false, "1.9–6.2 kHz")).toContain("doesn't sound like Chirp tones");
    expect(describeHearing(9, null, "1.9–6.2 kHz")).toContain("Checking whether it's Chirp");
  });
});
