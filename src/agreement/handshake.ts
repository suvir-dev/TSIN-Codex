/**
 * The agreement handshake as a pure state machine: no audio, no timers.
 * Owner: lead. Rules are in docs/agreement.md.
 *
 *   Lender:   draft -> terms-sent -> agreed
 *   Borrower: waiting-for-terms -> review -> waiting-for-lender -> agreed
 *   Either:   mismatch (with a reason) -> start over
 *
 * `step` takes the current state and an event and returns the next state,
 * the messages to chirp (in order), and notices to show. The caller does the
 * sound; this module never does.
 */
import { matchCode, signTerms, termsHash, verifySignedAgreement, verifyTermsSignature } from "./crypto";
import { decodeAgreementMessage, encodeSignature, encodeTerms, isAgreementPayload } from "./record";
import { AgreementError, HASH_PREFIX_BYTES, toHex } from "./types";
import type { Bilingual, KeyPair, SignatureMessage, SignedAgreement, SignerRole, Terms } from "./types";

export type Phase = "draft" | "terms-sent" | "waiting-for-terms" | "review" | "waiting-for-lender" | "agreed" | "mismatch";

export interface HandshakeState {
  /** This phone's role. */
  readonly role: SignerRole;
  readonly phase: Phase;
  readonly keys: KeyPair;
  /** The terms message this handshake is about (sent by the lender, received by the borrower). */
  readonly termsBytes: Uint8Array | null;
  readonly terms: Terms | null;
  /** "482 913", once there are terms. */
  readonly matchCode: string | null;
  /** Verified (or own) signature messages, as sent. */
  readonly borrowerSignature: Uint8Array | null;
  readonly lenderSignature: Uint8Array | null;
  /** What "Send again" re-chirps. */
  readonly lastSent: Uint8Array | null;
  /** Why the handshake stopped, when phase is "mismatch". */
  readonly mismatch: Bilingual | null;
  /** Hex of every agreement message already handled, for ignoring duplicates. */
  readonly seen: readonly string[];
}

export type HandshakeEvent =
  /** Lender: holds "Send to borrower". */
  | { type: "send-terms"; terms: Terms }
  /** Borrower: holds "Sign". */
  | { type: "sign" }
  /** Any payload this phone decoded, text or agreement. */
  | { type: "heard"; bytes: Uint8Array }
  /** Re-chirp the last message. Always safe. */
  | { type: "send-again" }
  | { type: "start-over" };

export interface HandshakeStep {
  state: HandshakeState;
  /** Agreement messages to chirp now, in order. */
  send: Uint8Array[];
  notices: Bilingual[];
}

export const MISMATCH_TERMS: Bilingual = { en: "These terms don't match.", th: "เงื่อนไขไม่ตรงกัน" };
export const MISMATCH_SIGNATURE: Bilingual = { en: "Signature check failed.", th: "ตรวจสอบลายเซ็นไม่ผ่าน" };

const NOTICE_OTHER_TERMS: Bilingual = {
  en: "Heard terms for a different agreement, so they were ignored.",
  th: "ได้ยินเงื่อนไขของสัญญาอื่น จึงไม่ได้นำมาใช้",
};
const NOTICE_UNREADABLE: Bilingual = {
  en: "Heard an agreement message this app can't read, so it was ignored.",
  th: "ได้ยินข้อความสัญญาที่แอปนี้อ่านไม่ได้ จึงไม่ได้นำมาใช้",
};
const NOTICE_RESENT_SIGNATURE: Bilingual = {
  en: "The borrower sent their signature again, so this phone is sending its signature back again.",
  th: "ผู้กู้ส่งลายเซ็นมาอีกครั้ง โทรศัพท์เครื่องนี้จึงส่งลายเซ็นกลับไปอีกครั้ง",
};
const NOTICE_TERMS_AGAIN: Bilingual = {
  en: "The lender sent the terms again, so they may not have heard your signature. Tap Send again.",
  th: "ผู้ให้กู้ส่งเงื่อนไขมาอีกครั้ง อาจยังไม่ได้ยินลายเซ็นของคุณ แตะ ส่งอีกครั้ง",
};

/** A fresh handshake: the lender starts with a draft, the borrower waits for terms. */
export function createHandshake(role: SignerRole, keys: KeyPair): HandshakeState {
  return {
    role,
    phase: role === "lender" ? "draft" : "waiting-for-terms",
    keys,
    termsBytes: null,
    terms: null,
    matchCode: null,
    borrowerSignature: null,
    lenderSignature: null,
    lastSent: null,
    mismatch: null,
    seen: [],
  };
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return !!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function result(state: HandshakeState, send: Uint8Array[] = [], notices: Bilingual[] = []): HandshakeStep {
  return { state, send, notices };
}

/** Records messages as handled, so hearing them again is ignored. */
function remember(state: HandshakeState, ...messages: Uint8Array[]): HandshakeState {
  const seen = new Set(state.seen);
  for (const message of messages) seen.add(toHex(message));
  return { ...state, seen: [...seen] };
}

function sendMessage(state: HandshakeState, message: Uint8Array, changes: Partial<HandshakeState>): HandshakeStep {
  const next = remember({ ...state, ...changes, lastSent: message }, message);
  return result(next, [message]);
}

function mismatch(state: HandshakeState, reason: Bilingual): HandshakeStep {
  return result({ ...state, phase: "mismatch", mismatch: reason }, [], [reason]);
}

export function step(state: HandshakeState, event: HandshakeEvent): HandshakeStep {
  switch (event.type) {
    case "start-over":
      return result(createHandshake(state.role, state.keys));
    case "send-again":
      return result(state, state.lastSent ? [state.lastSent] : []);
    case "send-terms": {
      if (state.role !== "lender" || state.phase !== "draft") return result(state);
      const termsBytes = encodeTerms(event.terms);
      return sendMessage(state, termsBytes, {
        phase: "terms-sent",
        termsBytes,
        terms: event.terms,
        matchCode: matchCode(termsBytes),
      });
    }
    case "sign": {
      if (state.role !== "borrower" || state.phase !== "review" || !state.termsBytes) return result(state);
      const signature = encodeSignature(signTerms("borrower", state.termsBytes, state.keys));
      return sendMessage(state, signature, { phase: "waiting-for-lender", borrowerSignature: signature });
    }
    case "heard":
      return heard(state, event.bytes);
  }
}

function heard(state: HandshakeState, bytes: Uint8Array): HandshakeStep {
  // Text messages are for the sound test, not the handshake.
  if (!isAgreementPayload(bytes)) return result(state);

  // An agreed lender hearing the borrower's signature again re-sends its own:
  // the borrower missed it.
  if (state.role === "lender" && state.phase === "agreed" && sameBytes(bytes, state.borrowerSignature) && state.lenderSignature) {
    return result(state, [state.lenderSignature], [NOTICE_RESENT_SIGNATURE]);
  }
  if (state.seen.includes(toHex(bytes))) {
    const termsAgain = state.role === "borrower" && state.phase === "waiting-for-lender" && sameBytes(bytes, state.termsBytes);
    return result(state, [], termsAgain ? [NOTICE_TERMS_AGAIN] : []);
  }

  let message;
  try {
    message = decodeAgreementMessage(bytes);
  } catch (error) {
    if (error instanceof AgreementError) return result(remember(state, bytes), [], [NOTICE_UNREADABLE]);
    throw error;
  }
  const next = remember(state, bytes);
  return message.type === "terms" ? heardTerms(next, message.terms, message.bytes) : heardSignature(next, message.signature);
}

function heardTerms(state: HandshakeState, terms: Terms, bytes: Uint8Array): HandshakeStep {
  // A lender never takes terms from the air; its own come back as duplicates.
  if (state.role === "lender") return result(state, [], state.phase === "terms-sent" ? [NOTICE_OTHER_TERMS] : []);
  if (state.phase === "waiting-for-terms") {
    return result({ ...state, phase: "review", terms, termsBytes: bytes, matchCode: matchCode(bytes) });
  }
  if (state.phase === "mismatch") return result(state);
  return result(state, [], [NOTICE_OTHER_TERMS]);
}

function heardSignature(state: HandshakeState, signature: SignatureMessage): HandshakeStep {
  // Our own signature, heard through our own microphone.
  if (sameBytes(signature.publicKey, state.keys.publicKey)) return result(state);

  if (state.role === "lender" && state.phase === "terms-sent" && signature.role === "borrower" && state.termsBytes) {
    if (!verifyFingerprint(signature, state.termsBytes)) return mismatch(state, MISMATCH_TERMS);
    if (!verifyTermsSignature(signature, state.termsBytes)) return mismatch(state, MISMATCH_SIGNATURE);
    const lenderSignature = encodeSignature(signTerms("lender", state.termsBytes, state.keys, signature.publicKey));
    return sendMessage(state, lenderSignature, {
      phase: "agreed",
      borrowerSignature: encodeSignature(signature),
      lenderSignature,
    });
  }

  if (state.role === "borrower" && state.phase === "waiting-for-lender" && signature.role === "lender" && state.termsBytes) {
    if (!verifyFingerprint(signature, state.termsBytes)) return mismatch(state, MISMATCH_TERMS);
    if (!verifyTermsSignature(signature, state.termsBytes, state.keys.publicKey)) return mismatch(state, MISMATCH_SIGNATURE);
    return result({ ...state, phase: "agreed", lenderSignature: encodeSignature(signature) });
  }

  // Anything else isn't for this step of the handshake.
  return result(state);
}

/** The signature carries the first 16 bytes of our terms' hash: it is about these terms. */
function verifyFingerprint(signature: SignatureMessage, termsBytes: Uint8Array): boolean {
  return sameBytes(signature.hashPrefix, termsHash(termsBytes).subarray(0, HASH_PREFIX_BYTES));
}

/**
 * The signed agreement, only when this phone holds the terms and both valid
 * signatures. Anything partial is null, never "agreed".
 */
export function signedAgreementOf(state: HandshakeState): SignedAgreement | null {
  if (state.phase !== "agreed" || !state.termsBytes || !state.terms || !state.borrowerSignature || !state.lenderSignature) return null;
  const borrower = state.borrowerSignature;
  const lender = state.lenderSignature;
  const agreement: SignedAgreement = {
    terms: state.terms,
    termsBytes: state.termsBytes,
    borrowerKey: borrower.slice(18, 50),
    borrowerSignature: borrower.slice(50),
    lenderKey: lender.slice(18, 50),
    lenderSignature: lender.slice(50),
  };
  return verifySignedAgreement(agreement).ok ? agreement : null;
}
