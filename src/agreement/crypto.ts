/**
 * Hashing, keys, signatures and signed records.
 * Owner: lead (L2b). See docs/agreement.md for the signing rules.
 */
import { notImplemented } from "./not-implemented";
import type { KeyPair, SignatureMessage, SignedAgreement, SignerRole, VerifyResult } from "./types";

/** SHA-256 of the complete terms message. */
export function termsHash(termsBytes: Uint8Array): Uint8Array {
  throw notImplemented("termsHash", termsBytes);
}

/** 6-digit match code shown as "482 913". */
export function matchCode(termsBytes: Uint8Array): string {
  throw notImplemented("matchCode", termsBytes);
}

/** 8 random bytes for a new agreement. */
export function newAgreementId(): Uint8Array {
  throw notImplemented("newAgreementId");
}

export function generateKeyPair(): KeyPair {
  throw notImplemented("generateKeyPair");
}

/** This phone's key pair, created on first use and kept in localStorage (demo-grade). */
export function loadOrCreateKeyPair(storage?: Storage): KeyPair {
  throw notImplemented("loadOrCreateKeyPair", storage);
}

/** "ab12 cd34": the first 4 bytes of a public key. */
export function keyLabel(publicKey: Uint8Array): string {
  throw notImplemented("keyLabel", publicKey);
}

/**
 * Signs terms as borrower or lender and returns the signature message.
 * The lender must pass the borrower's public key, which the lender also signs.
 */
export function signTerms(role: SignerRole, termsBytes: Uint8Array, keys: KeyPair, borrowerKey?: Uint8Array): SignatureMessage {
  throw notImplemented("signTerms", role, termsBytes, keys, borrowerKey);
}

/** Checks a signature message against terms (and, for the lender, the borrower's key). */
export function verifyTermsSignature(message: SignatureMessage, termsBytes: Uint8Array, borrowerKey?: Uint8Array): boolean {
  throw notImplemented("verifyTermsSignature", message, termsBytes, borrowerKey);
}

/** "CHIRP1:" + base64url(terms + borrower key + borrower signature + lender key + lender signature). */
export function exportRecord(agreement: SignedAgreement): string {
  throw notImplemented("exportRecord", agreement);
}

/** Parses a CHIRP1 record without checking signatures. Throws AgreementError. */
export function importRecord(text: string): SignedAgreement {
  throw notImplemented("importRecord", text);
}

/** Parses (if given text) and checks both signatures. Never throws. */
export function verifySignedAgreement(record: string | SignedAgreement): VerifyResult {
  throw notImplemented("verifySignedAgreement", record);
}
