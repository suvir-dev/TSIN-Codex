import { describe, expect, it } from "vitest";
import { impairSamples } from "../lib/channel";
import { GGWAVE_SAMPLE_RATE, encodeBytesToWaveform, receiveAll } from "../lib/wave";
import { exportRecord, generateKeyPair, verifySignedAgreement } from "./crypto";
import { createHandshake, signedAgreementOf, step } from "./handshake";
import type { HandshakeState } from "./handshake";
import type { Terms } from "./types";

const SR = GGWAVE_SAMPLE_RATE;

const terms: Terms = {
  agreementId: Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 0, 1, 2, 3]),
  createdAt: 1_795_000_000,
  amount: 12_000,
  instalments: 6,
  perInstalment: 2_100,
  daysBetween: 30,
  firstDueDate: 20_810,
  lateFee: 150,
  lenderName: "สมชาย ใจดี",
  borrowerName: "Somying Rakdee",
};

/** One message through the simulated room: ggwave audio, noise, echo, clock drift, then the receiver. */
async function overTheAir(bytes: Uint8Array, seed: number): Promise<Uint8Array[]> {
  const audio = await encodeBytesToWaveform(bytes);
  const heard = impairSamples(audio, SR, {
    noiseAmplitude: 0.05,
    echo: { decayMs: 100, directToEchoDb: 3 },
    timingScale: 1.00012,
    leadingSilenceMs: 400,
    gainChangeDb: -6,
    seed,
  });
  const events = await receiveAll(heard, SR);
  return events.flatMap((event) => (event.type === "data" ? [event.bytes] : []));
}

/** Sends each message from one phone to both: the other phone, and its own open microphone. */
async function broadcast(messages: Uint8Array[], phones: HandshakeState[], seed: number): Promise<HandshakeState[]> {
  for (const message of messages) {
    const decoded = await overTheAir(message, seed);
    expect(decoded).toEqual([message]);
    phones = phones.map((phone) => decoded.reduce((state, bytes) => step(state, { type: "heard", bytes }).state, phone));
  }
  return phones;
}

describe("agreement handshake through the simulated room", () => {
  it("ends with both phones agreed on identical records, through noise and echo", { timeout: 180_000 }, async () => {
    let lender = createHandshake("lender", generateKeyPair());
    let borrower = createHandshake("borrower", generateKeyPair());

    const sent = step(lender, { type: "send-terms", terms });
    lender = sent.state;
    [lender, borrower] = await broadcast(sent.send, [lender, borrower], 1);
    expect(borrower.phase).toBe("review");
    expect(borrower.matchCode).toBe(lender.matchCode);

    const signed = step(borrower, { type: "sign" });
    borrower = signed.state;
    // The lender answers its own signature automatically, which is chirped next.
    let outbox: Uint8Array[] = [];
    for (const message of signed.send) {
      const decoded = await overTheAir(message, 2);
      expect(decoded).toEqual([message]);
      for (const bytes of decoded) {
        const answered = step(lender, { type: "heard", bytes });
        lender = answered.state;
        outbox = outbox.concat(answered.send);
        borrower = step(borrower, { type: "heard", bytes }).state;
      }
    }
    expect(lender.phase).toBe("agreed");
    [lender, borrower] = await broadcast(outbox, [lender, borrower], 3);
    expect(borrower.phase).toBe("agreed");

    const lenderRecord = signedAgreementOf(lender);
    const borrowerRecord = signedAgreementOf(borrower);
    expect(lenderRecord).not.toBeNull();
    expect(exportRecord(lenderRecord!)).toBe(exportRecord(borrowerRecord!));
    expect(verifySignedAgreement(exportRecord(borrowerRecord!)).ok).toBe(true);
  });

  it("recovers when the borrower misses the lender's signature: Send again, and the lender answers again", { timeout: 180_000 }, async () => {
    let lender = createHandshake("lender", generateKeyPair());
    let borrower = createHandshake("borrower", generateKeyPair());
    const sent = step(lender, { type: "send-terms", terms });
    lender = sent.state;
    [borrower] = await broadcast(sent.send, [borrower], 4);
    const signed = step(borrower, { type: "sign" });
    borrower = signed.state;
    [lender] = await broadcast(signed.send, [lender], 5);
    expect(lender.phase).toBe("agreed");
    // The lender's signature is lost on the way; the borrower is still waiting.
    expect(borrower.phase).toBe("waiting-for-lender");

    const again = step(borrower, { type: "send-again" });
    const decoded = await overTheAir(again.send[0], 6);
    const answered = step(lender, { type: "heard", bytes: decoded[0] });
    expect(answered.send).toHaveLength(1);
    [borrower] = await broadcast(answered.send, [borrower], 7);
    expect(borrower.phase).toBe("agreed");
    expect(exportRecord(signedAgreementOf(borrower)!)).toBe(exportRecord(signedAgreementOf(lender)!));
  });
});
