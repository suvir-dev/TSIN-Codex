/**
 * "Simulate agreement": the full handshake on one device. Two in-memory phones
 * with their own keys exchange all three messages through the simulated room
 * (ggwave audio, noise, echo, clock drift), exactly the path real sound takes
 * minus the speaker and microphone. Owner: lead.
 */
import { simulateBytes } from "../lib/audio";
import type { SampleImpairments } from "../lib/channel";
import { exportRecord, generateKeyPair, newAgreementId } from "./crypto";
import { createHandshake, signedAgreementOf, step } from "./handshake";
import type { HandshakeState } from "./handshake";
import { buildTerms } from "./schedule";
import type { ScheduleInput } from "./schedule";
import type { Bilingual, SignedAgreement, Terms, TermsInput } from "./types";

export interface SimulationStep extends Bilingual {
  ok: boolean;
}

export interface SimulationOutcome {
  ok: boolean;
  steps: SimulationStep[];
  /** Present only when both simulated phones agreed on identical records. */
  agreement: SignedAgreement | null;
}

/** A realistic small room: some noise, an echo, a little clock drift, a late start. */
export const SIMULATED_ROOM: SampleImpairments = {
  noiseAmplitude: 0.05,
  echo: { decayMs: 100, directToEchoDb: 3 },
  timingScale: 1.00012,
  leadingSilenceMs: 400,
  gainChangeDb: -6,
};

/** The example loan, as the lender would enter it: ฿5,000 at 2% a month, paid monthly over 3 months. */
export function exampleSchedule(now = Date.now()): ScheduleInput {
  const today = Math.floor(now / 86_400_000);
  return {
    lenderName: "สมชาย ใจดี",
    borrowerName: "Somying Rakdee",
    amount: 5_000,
    ratePercent: 2,
    rateUnit: "month",
    repayLength: 3,
    repayUnit: "months",
    frequency: "monthly",
    firstDueDate: today + 30,
    lateFee: 50,
  };
}

/** The example loan's signed terms, worked out by the same schedule rules as the form. */
export function exampleTerms(now = Date.now()): TermsInput {
  const built = buildTerms(exampleSchedule(now));
  if ("error" in built) throw new Error(built.error.en);
  return built.terms;
}

export async function simulateAgreement(
  input: TermsInput,
  onStep: (step: SimulationStep) => void = () => {},
  room: SampleImpairments = SIMULATED_ROOM,
): Promise<SimulationOutcome> {
  const steps: SimulationStep[] = [];
  const report = (ok: boolean, en: string, th: string) => {
    const item = { ok, en, th };
    steps.push(item);
    onStep(item);
    return item;
  };
  const terms: Terms = { ...input, agreementId: newAgreementId(), createdAt: Math.floor(Date.now() / 1000) };
  let lender: HandshakeState = createHandshake("lender", generateKeyPair());
  let borrower: HandshakeState = createHandshake("borrower", generateKeyPair());
  let seed = 1;

  /** One chirp through the simulated room; returns what the other phone decoded. */
  const chirp = async (bytes: Uint8Array) => simulateBytes(bytes, { ...room, seed: seed++ });

  try {
    const sent = step(lender, { type: "send-terms", terms });
    lender = sent.state;
    for (const bytes of await chirp(sent.send[0])) borrower = step(borrower, { type: "heard", bytes }).state;
    if (borrower.phase !== "review") {
      report(false, "The borrower's phone didn't decode the terms.", "โทรศัพท์ผู้กู้ถอดรหัสเงื่อนไขไม่ได้");
      return { ok: false, steps, agreement: null };
    }
    report(true, `Terms chirped and decoded. Both phones show match code ${borrower.matchCode}.`, `ส่งเงื่อนไขสำเร็จ รหัสยืนยันตรงกัน ${borrower.matchCode}`);

    const signed = step(borrower, { type: "sign" });
    borrower = signed.state;
    let replies: Uint8Array[] = [];
    for (const bytes of await chirp(signed.send[0])) {
      const answered = step(lender, { type: "heard", bytes });
      lender = answered.state;
      replies = replies.concat(answered.send);
    }
    if (lender.phase !== "agreed" || replies.length === 0) {
      report(false, "The lender's phone didn't accept the borrower's signature.", "โทรศัพท์ผู้ให้กู้ไม่ยอมรับลายเซ็นของผู้กู้");
      return { ok: false, steps, agreement: null };
    }
    report(true, "Borrower signed. The lender's phone checked the signature and signed back.", "ผู้กู้ลงนามแล้ว โทรศัพท์ผู้ให้กู้ตรวจลายเซ็นและลงนามกลับ");

    for (const bytes of await chirp(replies[0])) borrower = step(borrower, { type: "heard", bytes }).state;
    const lenderRecord = signedAgreementOf(lender);
    const borrowerRecord = signedAgreementOf(borrower);
    if (!lenderRecord || !borrowerRecord || exportRecord(lenderRecord) !== exportRecord(borrowerRecord)) {
      report(false, "The borrower's phone didn't receive a valid lender signature.", "โทรศัพท์ผู้กู้ไม่ได้รับลายเซ็นของผู้ให้กู้ที่ถูกต้อง");
      return { ok: false, steps, agreement: null };
    }
    report(true, "Both phones agreed, with identical signed records.", "ทั้งสองเครื่องตกลงกันแล้ว และมีบันทึกที่ลงนามตรงกัน");
    return { ok: true, steps, agreement: borrowerRecord };
  } catch (error) {
    report(false, `The simulation stopped: ${error instanceof Error ? error.message : String(error)}`, "การจำลองหยุดทำงาน");
    return { ok: false, steps, agreement: null };
  }
}
