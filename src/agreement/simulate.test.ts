import { describe, expect, it } from "vitest";
import { verifySignedAgreement } from "./crypto";
import { exampleTerms, simulateAgreement } from "./simulate";

describe("simulate agreement on one device", () => {
  it("runs the whole handshake through the simulated room and agrees", { timeout: 180_000 }, async () => {
    const seen: string[] = [];
    const outcome = await simulateAgreement(exampleTerms(Date.UTC(2026, 10, 28)), (step) => seen.push(step.en));
    expect(outcome.ok).toBe(true);
    expect(outcome.steps.map((step) => step.ok)).toEqual([true, true, true]);
    expect(seen[0]).toMatch(/match code \d{3} \d{3}/);
    expect(outcome.agreement && verifySignedAgreement(outcome.agreement).ok).toBe(true);
  });

  it("reports where it failed when the channel breaks the tones", { timeout: 180_000 }, async () => {
    const outcome = await simulateAgreement(exampleTerms(), () => {}, { timingScale: 1.03, noiseAmplitude: 0.05, seed: 1 });
    expect(outcome.ok).toBe(false);
    expect(outcome.agreement).toBeNull();
    expect(outcome.steps.at(-1)?.ok).toBe(false);
  });
});
