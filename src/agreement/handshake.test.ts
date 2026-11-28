import { describe, expect, it } from "vitest";
import { exportRecord, generateKeyPair, signTerms, verifySignedAgreement } from "./crypto";
import { MISMATCH_SIGNATURE, MISMATCH_TERMS, createHandshake, signedAgreementOf, step } from "./handshake";
import type { HandshakeState } from "./handshake";
import { encodeSignature, encodeTerms } from "./record";
import type { Terms } from "./types";

const lenderKeys = generateKeyPair();
const borrowerKeys = generateKeyPair();

const sample = (overrides: Partial<Terms> = {}): Terms => ({
  agreementId: Uint8Array.from([1, 1, 2, 3, 5, 8, 13, 21]),
  createdAt: 1_795_000_000,
  amount: 5_000,
  instalments: 3,
  perInstalment: 1_800,
  daysBetween: 30,
  firstDueDate: 20_792,
  lateFee: 100,
  lenderName: "สมชาย",
  borrowerName: "Somying",
  ...overrides,
});

/** Runs the whole handshake without sound; returns both phones' states and the three messages. */
function handshake(terms = sample()) {
  let lender = createHandshake("lender", lenderKeys);
  let borrower = createHandshake("borrower", borrowerKeys);
  const sent = step(lender, { type: "send-terms", terms });
  lender = sent.state;
  const [termsMessage] = sent.send;
  borrower = step(borrower, { type: "heard", bytes: termsMessage }).state;
  const signed = step(borrower, { type: "sign" });
  borrower = signed.state;
  const [borrowerSignature] = signed.send;
  const answered = step(lender, { type: "heard", bytes: borrowerSignature });
  lender = answered.state;
  const [lenderSignature] = answered.send;
  borrower = step(borrower, { type: "heard", bytes: lenderSignature }).state;
  return { lender, borrower, termsMessage, borrowerSignature, lenderSignature };
}

/** The borrower, part-way: holding the terms, about to sign. */
function borrowerInReview(terms = sample()): HandshakeState {
  const termsMessage = step(createHandshake("lender", lenderKeys), { type: "send-terms", terms }).send[0];
  return step(createHandshake("borrower", borrowerKeys), { type: "heard", bytes: termsMessage }).state;
}

/** A step that changes nothing and says nothing. */
function expectIgnored(state: HandshakeState, bytes: Uint8Array) {
  const result = step(state, { type: "heard", bytes });
  expect(result.send).toEqual([]);
  expect(result.notices).toEqual([]);
  expect(result.state.phase).toBe(state.phase);
  expect(result.state.termsBytes).toEqual(state.termsBytes);
  return result;
}

describe("handshake", () => {
  it("goes draft → terms-sent → agreed and waiting → review → waiting → agreed", () => {
    let lender = createHandshake("lender", lenderKeys);
    let borrower = createHandshake("borrower", borrowerKeys);
    expect([lender.phase, borrower.phase]).toEqual(["draft", "waiting-for-terms"]);

    const sent = step(lender, { type: "send-terms", terms: sample() });
    lender = sent.state;
    expect(lender.phase).toBe("terms-sent");
    expect(sent.send).toEqual([encodeTerms(sample())]);

    borrower = step(borrower, { type: "heard", bytes: sent.send[0] }).state;
    expect(borrower.phase).toBe("review");
    expect(borrower.terms).toEqual(sample());
    expect(borrower.matchCode).toBe(lender.matchCode);
    expect(borrower.matchCode).toMatch(/^\d{3} \d{3}$/);

    const signed = step(borrower, { type: "sign" });
    borrower = signed.state;
    expect(borrower.phase).toBe("waiting-for-lender");
    expect(signed.send).toHaveLength(1);

    const answered = step(lender, { type: "heard", bytes: signed.send[0] });
    lender = answered.state;
    expect(lender.phase).toBe("agreed");
    expect(answered.send).toHaveLength(1);

    borrower = step(borrower, { type: "heard", bytes: answered.send[0] }).state;
    expect(borrower.phase).toBe("agreed");

    const lenderRecord = signedAgreementOf(lender);
    const borrowerRecord = signedAgreementOf(borrower);
    expect(lenderRecord && verifySignedAgreement(lenderRecord).ok).toBe(true);
    expect(lenderRecord && exportRecord(lenderRecord)).toBe(borrowerRecord && exportRecord(borrowerRecord));
  });

  it("ignores text payloads", () => {
    for (const state of [createHandshake("lender", lenderKeys), borrowerInReview(), handshake().lender]) {
      expectIgnored(state, new TextEncoder().encode("hello"));
    }
  });

  it("ignores its own messages", () => {
    const { lender, borrower, termsMessage, borrowerSignature, lenderSignature } = handshake();
    expectIgnored(lender, termsMessage);
    expectIgnored(lender, lenderSignature);
    expectIgnored(borrower, borrowerSignature);
    // The lender's own terms, heard back while waiting for the borrower.
    const waiting = step(createHandshake("lender", lenderKeys), { type: "send-terms", terms: sample() });
    expectIgnored(waiting.state, waiting.send[0]);
  });

  it("ignores exact duplicates", () => {
    const review = borrowerInReview();
    expectIgnored(review, encodeTerms(sample()));
    const { borrower, lenderSignature } = handshake();
    expectIgnored(borrower, lenderSignature);
  });

  it("re-sends the lender's signature when an agreed lender hears the borrower's again", () => {
    const { lender, borrowerSignature, lenderSignature } = handshake();
    const again = step(lender, { type: "heard", bytes: borrowerSignature });
    expect(again.send).toEqual([lenderSignature]);
    expect(again.notices).toHaveLength(1);
    expect(again.state.phase).toBe("agreed");
  });

  it("tells the borrower to send again when the lender re-sends the terms", () => {
    const { termsMessage } = handshake();
    const waiting = step(borrowerInReview(), { type: "sign" }).state;
    const result = step(waiting, { type: "heard", bytes: termsMessage });
    expect(result.send).toEqual([]);
    expect(result.notices[0].en).toContain("Send again");
  });

  it("stops with \"These terms don't match\" when a signature is for other terms", () => {
    const otherTerms = encodeTerms(sample({ amount: 9_000 }));
    const lender = step(createHandshake("lender", lenderKeys), { type: "send-terms", terms: sample() }).state;
    const otherBorrowerSignature = encodeSignature(signTerms("borrower", otherTerms, borrowerKeys));
    const result = step(lender, { type: "heard", bytes: otherBorrowerSignature });
    expect(result.state.phase).toBe("mismatch");
    expect(result.state.mismatch).toEqual(MISMATCH_TERMS);
    expect(signedAgreementOf(result.state)).toBeNull();

    const waiting = step(borrowerInReview(), { type: "sign" }).state;
    const otherLenderSignature = encodeSignature(signTerms("lender", otherTerms, lenderKeys, borrowerKeys.publicKey));
    expect(step(waiting, { type: "heard", bytes: otherLenderSignature }).state.mismatch).toEqual(MISMATCH_TERMS);
  });

  it("stops with \"Signature check failed\" when a signature doesn't verify", () => {
    const termsBytes = encodeTerms(sample());
    const lender = step(createHandshake("lender", lenderKeys), { type: "send-terms", terms: sample() }).state;
    const forged = encodeSignature(signTerms("borrower", termsBytes, borrowerKeys));
    forged[60] ^= 0xff;
    const result = step(lender, { type: "heard", bytes: forged });
    expect(result.state.mismatch).toEqual(MISMATCH_SIGNATURE);
    expect(signedAgreementOf(result.state)).toBeNull();

    // A lender signature bound to someone else's key doesn't verify for this borrower.
    const waiting = step(borrowerInReview(), { type: "sign" }).state;
    const wrongBinding = encodeSignature(signTerms("lender", termsBytes, lenderKeys, generateKeyPair().publicKey));
    expect(step(waiting, { type: "heard", bytes: wrongBinding }).state.mismatch).toEqual(MISMATCH_SIGNATURE);
  });

  it("ignores terms for a different agreement while reviewing or waiting, with a notice", () => {
    const other = step(createHandshake("lender", generateKeyPair()), { type: "send-terms", terms: sample({ amount: 1_000 }) }).send[0];
    const review = borrowerInReview();
    const waiting = step(review, { type: "sign" }).state;
    const lenderWaiting = step(createHandshake("lender", lenderKeys), { type: "send-terms", terms: sample() }).state;
    for (const state of [review, waiting, lenderWaiting]) {
      const result = step(state, { type: "heard", bytes: other });
      expect(result.state.phase).toBe(state.phase);
      expect(result.state.termsBytes).toEqual(state.termsBytes);
      expect(result.notices).toHaveLength(1);
      expect(result.notices[0].en).toContain("different agreement");
    }
  });

  it("ignores an unreadable agreement message with a notice", () => {
    const result = step(borrowerInReview(), { type: "heard", bytes: Uint8Array.from([0xf5, 0x09, 1, 2, 3]) });
    expect(result.state.phase).toBe("review");
    expect(result.notices).toHaveLength(1);
  });

  it("makes Send again re-chirp the last message, safely", () => {
    expect(step(createHandshake("lender", lenderKeys), { type: "send-again" }).send).toEqual([]);
    const { lender, borrower, termsMessage, borrowerSignature, lenderSignature } = handshake();
    expect(step(lender, { type: "send-again" })).toEqual({ state: lender, send: [lenderSignature], notices: [] });
    expect(step(borrower, { type: "send-again" }).send).toEqual([borrowerSignature]);
    const waiting = step(createHandshake("lender", lenderKeys), { type: "send-terms", terms: sample() }).state;
    expect(step(waiting, { type: "send-again" }).send).toEqual([termsMessage]);
  });

  it("ignores actions that don't fit the role or phase", () => {
    const lender = createHandshake("lender", lenderKeys);
    expect(step(lender, { type: "sign" })).toEqual({ state: lender, send: [], notices: [] });
    const borrower = createHandshake("borrower", borrowerKeys);
    expect(step(borrower, { type: "send-terms", terms: sample() }).send).toEqual([]);
    expect(step(borrower, { type: "sign" }).send).toEqual([]);
    // A lender signature before the borrower has signed is ignored.
    const { lenderSignature } = handshake();
    expectIgnored(borrowerInReview(), lenderSignature);
  });

  it("starts over from scratch, forgetting what it heard", () => {
    const failed = step(step(createHandshake("lender", lenderKeys), { type: "send-terms", terms: sample() }).state, {
      type: "heard",
      bytes: encodeSignature(signTerms("borrower", encodeTerms(sample({ amount: 1 })), borrowerKeys)),
    }).state;
    expect(failed.phase).toBe("mismatch");
    const fresh = step(failed, { type: "start-over" }).state;
    expect(fresh).toEqual(createHandshake("lender", lenderKeys));
    const { termsMessage } = handshake();
    const borrower = step(step(borrowerInReview(), { type: "start-over" }).state, { type: "heard", bytes: termsMessage }).state;
    expect(borrower.phase).toBe("review");
  });

  it("never treats anything partial as agreed", () => {
    const { lender, borrower } = handshake();
    expect(signedAgreementOf(createHandshake("lender", lenderKeys))).toBeNull();
    expect(signedAgreementOf(borrowerInReview())).toBeNull();
    expect(signedAgreementOf(step(borrowerInReview(), { type: "sign" }).state)).toBeNull();
    // A state claiming "agreed" with a damaged signature is still not agreed.
    const damaged = lender.lenderSignature!.slice();
    damaged[100] ^= 1;
    expect(signedAgreementOf({ ...lender, lenderSignature: damaged })).toBeNull();
    expect(signedAgreementOf({ ...borrower, borrowerSignature: null })).toBeNull();
  });
});
