/**
 * Terms and signature messages: bytes on the wire to typed values and back.
 * Owner: lead. See docs/agreement.md for the byte layout.
 *
 * Every record has exactly one valid encoding: decoding rejects anything the
 * encoder wouldn't produce, so two different byte strings can never show the
 * same agreement.
 */
import {
  AGREEMENT_ID_BYTES,
  AGREEMENT_MARKER,
  AgreementError,
  HASH_PREFIX_BYTES,
  LIMITS,
  MAX_TERMS_BYTES,
  MESSAGE_TYPE,
  MIN_TERMS_BYTES,
  PUBLIC_KEY_BYTES,
  SIGNATURE_BYTES,
  SIGNATURE_MESSAGE_BYTES,
  TERMS_FIXED_BYTES,
  normaliseName,
} from "./types";
import type { AgreementMessage, SignatureMessage, Terms } from "./types";

const UINT32_MAX = 0xffff_ffff;
/** Control characters have no place in a name and could hide differences. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** True when a decoded payload is an agreement message (byte 0 is 0xF5). */
export function isAgreementPayload(bytes: Uint8Array): boolean {
  return bytes.length > 0 && bytes[0] === AGREEMENT_MARKER;
}

function checkRange(field: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new AgreementError("out-of-range", `${field} must be a whole number from ${min} to ${max}.`);
  }
}

function checkNameText(field: string, name: string): void {
  if (CONTROL.test(name)) throw new AgreementError("bad-name", `${field} contains a control character.`);
}

function encodeName(field: string, name: string): Uint8Array {
  const normalised = normaliseName(name);
  checkNameText(field, normalised);
  const bytes = new TextEncoder().encode(normalised);
  checkRange(`${field} length in bytes`, bytes.length, LIMITS.nameBytes.min, LIMITS.nameBytes.max);
  return bytes;
}

function checkTermsValues(terms: Terms): void {
  if (!(terms.agreementId instanceof Uint8Array) || terms.agreementId.length !== AGREEMENT_ID_BYTES) {
    throw new AgreementError("out-of-range", `The agreement ID must be ${AGREEMENT_ID_BYTES} bytes.`);
  }
  checkRange("Created at", terms.createdAt, 1, UINT32_MAX);
  checkRange("Amount lent", terms.amount, LIMITS.amount.min, LIMITS.amount.max);
  checkRange("Number of instalments", terms.instalments, LIMITS.instalments.min, LIMITS.instalments.max);
  checkRange("Amount per instalment", terms.perInstalment, LIMITS.perInstalment.min, LIMITS.perInstalment.max);
  checkRange("Days between instalments", terms.daysBetween, LIMITS.daysBetween.min, LIMITS.daysBetween.max);
  checkRange("First due date", terms.firstDueDate, LIMITS.firstDueDate.min, LIMITS.firstDueDate.max);
  checkRange("Late fee", terms.lateFee, LIMITS.lateFee.min, LIMITS.lateFee.max);
}

/** Encodes terms as a terms message. Names are trimmed and NFC-normalised first. Throws AgreementError. */
export function encodeTerms(terms: Terms): Uint8Array {
  checkTermsValues(terms);
  const lender = encodeName("Lender name", terms.lenderName);
  const borrower = encodeName("Borrower name", terms.borrowerName);
  const bytes = new Uint8Array(TERMS_FIXED_BYTES + lender.length + borrower.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = AGREEMENT_MARKER;
  bytes[1] = MESSAGE_TYPE.terms;
  bytes.set(terms.agreementId, 2);
  view.setUint32(10, terms.createdAt);
  view.setUint32(14, terms.amount);
  bytes[18] = terms.instalments;
  view.setUint32(19, terms.perInstalment);
  view.setUint16(23, terms.daysBetween);
  view.setUint16(25, terms.firstDueDate);
  view.setUint16(27, terms.lateFee);
  bytes[29] = lender.length;
  bytes.set(lender, 30);
  bytes[30 + lender.length] = borrower.length;
  bytes.set(borrower, 31 + lender.length);
  return bytes;
}

function checkHeader(bytes: Uint8Array, type: number): void {
  if (bytes[0] !== AGREEMENT_MARKER) throw new AgreementError("bad-marker", "This is not an agreement message.");
  if (bytes[1] !== type) throw new AgreementError("bad-type", "Unexpected agreement message type.");
}

function decodeName(field: string, bytes: Uint8Array): string {
  let name: string;
  try {
    name = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AgreementError("bad-utf8", `${field} is not valid UTF-8.`);
  }
  if (normaliseName(name) !== name) {
    throw new AgreementError("bad-name", `${field} must be trimmed and NFC-normalised.`);
  }
  checkNameText(field, name);
  return name;
}

/** Decodes a terms message, rejecting anything outside the spec. Throws AgreementError. */
export function decodeTerms(bytes: Uint8Array): Terms {
  if (bytes.length < MIN_TERMS_BYTES || bytes.length > MAX_TERMS_BYTES) {
    throw new AgreementError("bad-length", `A terms message is ${MIN_TERMS_BYTES}–${MAX_TERMS_BYTES} bytes.`);
  }
  checkHeader(bytes, MESSAGE_TYPE.terms);
  const lenderLength = bytes[29];
  const borrowerLengthAt = 30 + lenderLength;
  const borrowerLength = borrowerLengthAt < bytes.length ? bytes[borrowerLengthAt] : -1;
  if (TERMS_FIXED_BYTES + lenderLength + borrowerLength !== bytes.length) {
    throw new AgreementError("bad-length", "The name lengths don't match the message length.");
  }
  checkRange("Lender name length in bytes", lenderLength, LIMITS.nameBytes.min, LIMITS.nameBytes.max);
  checkRange("Borrower name length in bytes", borrowerLength, LIMITS.nameBytes.min, LIMITS.nameBytes.max);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const terms: Terms = {
    agreementId: bytes.slice(2, 10),
    createdAt: view.getUint32(10),
    amount: view.getUint32(14),
    instalments: bytes[18],
    perInstalment: view.getUint32(19),
    daysBetween: view.getUint16(23),
    firstDueDate: view.getUint16(25),
    lateFee: view.getUint16(27),
    lenderName: decodeName("Lender name", bytes.subarray(30, borrowerLengthAt)),
    borrowerName: decodeName("Borrower name", bytes.subarray(borrowerLengthAt + 1)),
  };
  checkTermsValues(terms);
  return terms;
}

function roleType(role: SignatureMessage["role"]): number {
  return role === "borrower" ? MESSAGE_TYPE.borrowerSignature : MESSAGE_TYPE.lenderSignature;
}

/** Encodes a 114-byte signature message. Throws AgreementError. */
export function encodeSignature(message: SignatureMessage): Uint8Array {
  if (message.role !== "borrower" && message.role !== "lender") {
    throw new AgreementError("bad-type", "A signature is either the borrower's or the lender's.");
  }
  const parts: Array<[string, Uint8Array, number]> = [
    ["Terms fingerprint", message.hashPrefix, HASH_PREFIX_BYTES],
    ["Public key", message.publicKey, PUBLIC_KEY_BYTES],
    ["Signature", message.signature, SIGNATURE_BYTES],
  ];
  for (const [field, value, length] of parts) {
    if (!(value instanceof Uint8Array) || value.length !== length) {
      throw new AgreementError("out-of-range", `${field} must be ${length} bytes.`);
    }
  }
  const bytes = new Uint8Array(SIGNATURE_MESSAGE_BYTES);
  bytes[0] = AGREEMENT_MARKER;
  bytes[1] = roleType(message.role);
  bytes.set(message.hashPrefix, 2);
  bytes.set(message.publicKey, 2 + HASH_PREFIX_BYTES);
  bytes.set(message.signature, 2 + HASH_PREFIX_BYTES + PUBLIC_KEY_BYTES);
  return bytes;
}

/** Decodes a signature message. Throws AgreementError. */
export function decodeSignature(bytes: Uint8Array): SignatureMessage {
  if (bytes.length !== SIGNATURE_MESSAGE_BYTES) {
    throw new AgreementError("bad-length", `A signature message is ${SIGNATURE_MESSAGE_BYTES} bytes.`);
  }
  if (bytes[0] !== AGREEMENT_MARKER) throw new AgreementError("bad-marker", "This is not an agreement message.");
  let role: SignatureMessage["role"];
  if (bytes[1] === MESSAGE_TYPE.borrowerSignature) role = "borrower";
  else if (bytes[1] === MESSAGE_TYPE.lenderSignature) role = "lender";
  else throw new AgreementError("bad-type", "Unexpected agreement message type.");
  const keyAt = 2 + HASH_PREFIX_BYTES;
  const signatureAt = keyAt + PUBLIC_KEY_BYTES;
  return {
    role,
    hashPrefix: bytes.slice(2, keyAt),
    publicKey: bytes.slice(keyAt, signatureAt),
    signature: bytes.slice(signatureAt),
  };
}

/** Decodes any agreement message by its type byte. Throws AgreementError. */
export function decodeAgreementMessage(bytes: Uint8Array): AgreementMessage {
  if (!isAgreementPayload(bytes)) throw new AgreementError("bad-marker", "This is not an agreement message.");
  if (bytes.length < 2) throw new AgreementError("bad-length", "The agreement message is too short.");
  if (bytes[1] === MESSAGE_TYPE.terms) return { type: "terms", terms: decodeTerms(bytes), bytes: bytes.slice() };
  if (bytes[1] === MESSAGE_TYPE.borrowerSignature || bytes[1] === MESSAGE_TYPE.lenderSignature) {
    return { type: "signature", signature: decodeSignature(bytes), bytes: bytes.slice() };
  }
  throw new AgreementError("bad-type", "Unexpected agreement message type.");
}
