/**
 * Shared types and constants for loan agreements sent by sound.
 *
 * This file is the contract between the agreement modules. The byte layout
 * and signing rules are documented in docs/agreement.md.
 */

/** Byte 0 of every agreement message. It never occurs in valid UTF-8. */
export const AGREEMENT_MARKER = 0xf5;

/** Byte 1: the message type. */
export const MESSAGE_TYPE = {
  terms: 0x01,
  borrowerSignature: 0x02,
  lenderSignature: 0x03,
} as const;

export const AGREEMENT_ID_BYTES = 8;
/** Terms message bytes besides the two names. */
export const TERMS_FIXED_BYTES = 31;
export const MAX_NAME_BYTES = 30;
export const MIN_TERMS_BYTES = TERMS_FIXED_BYTES + 2;
export const MAX_TERMS_BYTES = TERMS_FIXED_BYTES + 2 * MAX_NAME_BYTES;
export const HASH_BYTES = 32;
export const HASH_PREFIX_BYTES = 16;
export const PUBLIC_KEY_BYTES = 32;
export const SECRET_KEY_BYTES = 32;
export const SIGNATURE_BYTES = 64;
export const SIGNATURE_MESSAGE_BYTES = 2 + HASH_PREFIX_BYTES + PUBLIC_KEY_BYTES + SIGNATURE_BYTES;
/** ASCII prefix of every signed byte string. */
export const SIGNING_CONTEXT = "chirp-agreement-v1";
/** Prefix of an exported signed record. */
export const RECORD_PREFIX = "CHIRP1:";

/** Allowed values. Names are measured in UTF-8 bytes after trimming and NFC normalisation. */
export const LIMITS = {
  amount: { min: 1, max: 10_000_000 },
  instalments: { min: 1, max: 120 },
  perInstalment: { min: 1, max: 10_000_000 },
  daysBetween: { min: 1, max: 365 },
  firstDueDate: { min: 1, max: 65_535 },
  lateFee: { min: 0, max: 65_535 },
  nameBytes: { min: 1, max: MAX_NAME_BYTES },
} as const;

export type Lang = "th" | "en";

/** Text in both languages. */
export interface Bilingual {
  th: string;
  en: string;
}

/** What the lender fills in. All money is whole baht. */
export interface TermsInput {
  lenderName: string;
  borrowerName: string;
  /** Amount lent. */
  amount: number;
  /** Number of instalments. */
  instalments: number;
  /** Amount per instalment. */
  perInstalment: number;
  /** Days between instalments. */
  daysBetween: number;
  /** First due date as days since 1970-01-01 (UTC). */
  firstDueDate: number;
  /** Late fee per late instalment; 0 means none. */
  lateFee: number;
}

export type TermsField = keyof TermsInput;

export const TERMS_FIELDS: readonly TermsField[] = [
  "lenderName",
  "borrowerName",
  "amount",
  "instalments",
  "perInstalment",
  "daysBetween",
  "firstDueDate",
  "lateFee",
];

/** The complete terms as sent: the lender's input plus an ID and creation time. */
export interface Terms extends TermsInput {
  /** 8 random bytes. */
  agreementId: Uint8Array;
  /** Unix seconds. */
  createdAt: number;
}

export type SignerRole = "borrower" | "lender";

/** A decoded signature message (type 0x02 borrower, 0x03 lender). */
export interface SignatureMessage {
  role: SignerRole;
  /** First 16 bytes of termsHash. */
  hashPrefix: Uint8Array;
  /** Signer's Ed25519 public key, 32 bytes. */
  publicKey: Uint8Array;
  /** Ed25519 signature, 64 bytes. */
  signature: Uint8Array;
}

/** Any decoded agreement message, with the exact bytes it came from. */
export type AgreementMessage =
  | { type: "terms"; terms: Terms; bytes: Uint8Array }
  | { type: "signature"; signature: SignatureMessage; bytes: Uint8Array };

export interface KeyPair {
  /** 32-byte Ed25519 secret key. */
  secretKey: Uint8Array;
  /** 32-byte Ed25519 public key. */
  publicKey: Uint8Array;
}

/** Terms plus both signatures: what "Agreed" means. */
export interface SignedAgreement {
  terms: Terms;
  /** The exact terms message that was hashed and signed. */
  termsBytes: Uint8Array;
  borrowerKey: Uint8Array;
  borrowerSignature: Uint8Array;
  lenderKey: Uint8Array;
  lenderSignature: Uint8Array;
}

export type VerifyFailure = "malformed" | "borrower-signature" | "lender-signature" | "same-key";

/** Result of checking a signed record. */
export type VerifyResult =
  | { ok: true; agreement: SignedAgreement; matchCode: string }
  | ({ ok: false; code: VerifyFailure } & Bilingual);

export type AgreementErrorCode =
  | "bad-marker"
  | "bad-type"
  | "bad-length"
  | "out-of-range"
  | "bad-utf8"
  | "bad-name"
  | "bad-record";

/** Thrown when bytes or text are not a valid agreement message or record. */
export class AgreementError extends Error {
  constructor(
    readonly code: AgreementErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AgreementError";
  }
}

/** Plain-text agreement in both languages, identical on every device. */
export type RenderedAgreement = Bilingual;

export type RedFlagId = "interest-above-cap" | "total-repaid-high" | "first-payment-soon" | "late-fee-high";

export interface RedFlag extends Bilingual {
  id: RedFlagId;
}

/** Trims and NFC-normalises a name the way the terms message stores it. */
export function normaliseName(name: string): string {
  return name.normalize("NFC").trim();
}

/** Length of text in UTF-8 bytes. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

const DAY_MS = 86_400_000;

/** "YYYY-MM-DD" (UTC) to days since 1970-01-01, or null if it isn't a real date. */
export function dayFromIsoDate(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, day);
  const check = new Date(time);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return Math.round(time / DAY_MS);
}

/** Days since 1970-01-01 to "YYYY-MM-DD" (UTC). */
export function isoDateFromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** The UTC day a Unix time falls on. */
export function dayFromUnixSeconds(seconds: number): number {
  return Math.floor(seconds / 86_400);
}

/** Every due date (days since 1970-01-01), first to last. */
export function dueDays(terms: TermsInput): number[] {
  return Array.from({ length: terms.instalments }, (_, i) => terms.firstDueDate + i * terms.daysBetween);
}

/** Total the borrower repays, excluding late fees. */
export function totalRepaid(terms: TermsInput): number {
  return terms.instalments * terms.perInstalment;
}

/** Lowercase hex. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
