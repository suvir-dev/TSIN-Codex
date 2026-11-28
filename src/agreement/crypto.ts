/**
 * Hashing, keys, signatures and signed records.
 * Owner: lead. See docs/agreement.md for the signing rules.
 *
 * Pure JavaScript (@noble), so signing works the same in every phone browser,
 * including over plain HTTP where WebCrypto isn't available. Keys live in
 * localStorage, which is demo-grade: anyone with the phone can read them.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { decodeTerms } from "./record";
import {
  AGREEMENT_ID_BYTES,
  AgreementError,
  HASH_PREFIX_BYTES,
  MAX_NAME_BYTES,
  MESSAGE_TYPE,
  PUBLIC_KEY_BYTES,
  RECORD_PREFIX,
  SECRET_KEY_BYTES,
  SIGNATURE_BYTES,
  SIGNING_CONTEXT,
  TERMS_FIXED_BYTES,
  toHex,
} from "./types";
import type { KeyPair, SignatureMessage, SignedAgreement, SignerRole, VerifyResult } from "./types";

const KEY_STORAGE = "chirp.key.v1";

/** SHA-256 of the complete terms message. */
export function termsHash(termsBytes: Uint8Array): Uint8Array {
  return sha256(termsBytes);
}

/** 6-digit match code shown as "482 913": first 4 hash bytes as uint32, mod 1,000,000. */
export function matchCode(termsBytes: Uint8Array): string {
  const hash = termsHash(termsBytes);
  const value = new DataView(hash.buffer, hash.byteOffset, 4).getUint32(0) % 1_000_000;
  const digits = String(value).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** 8 random bytes for a new agreement. */
export function newAgreementId(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(AGREEMENT_ID_BYTES));
}

export function generateKeyPair(): KeyPair {
  const { secretKey, publicKey } = ed25519.keygen();
  return { secretKey, publicKey };
}

function fromHex(hex: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) return null;
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** This phone's key pair, created on first use and kept in localStorage (demo-grade). */
export function loadOrCreateKeyPair(storage: Storage | undefined = defaultStorage()): KeyPair {
  try {
    const secretKey = fromHex(storage?.getItem(KEY_STORAGE) ?? "");
    if (secretKey && secretKey.length === SECRET_KEY_BYTES) {
      return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
    }
  } catch {
    /* Unreadable storage: make a new key below. */
  }
  const keys = generateKeyPair();
  try {
    storage?.setItem(KEY_STORAGE, toHex(keys.secretKey));
  } catch {
    /* Private browsing: the key lasts for this page only. */
  }
  return keys;
}

/** "ab12 cd34": the first 4 bytes of a public key. */
export function keyLabel(publicKey: Uint8Array): string {
  const hex = toHex(publicKey.subarray(0, 4));
  return `${hex.slice(0, 4)} ${hex.slice(4)}`;
}

/** ASCII context + type byte + termsHash, plus the borrower's key for the lender. */
function signedBytes(role: SignerRole, hash: Uint8Array, borrowerKey?: Uint8Array): Uint8Array {
  const context = new TextEncoder().encode(SIGNING_CONTEXT);
  const extra = role === "lender" ? borrowerKey ?? new Uint8Array(0) : new Uint8Array(0);
  const bytes = new Uint8Array(context.length + 1 + hash.length + extra.length);
  bytes.set(context);
  bytes[context.length] = role === "borrower" ? MESSAGE_TYPE.borrowerSignature : MESSAGE_TYPE.lenderSignature;
  bytes.set(hash, context.length + 1);
  bytes.set(extra, context.length + 1 + hash.length);
  return bytes;
}

function isKey(key: Uint8Array | undefined): key is Uint8Array {
  return key instanceof Uint8Array && key.length === PUBLIC_KEY_BYTES;
}

/**
 * Signs terms as borrower or lender and returns the signature message.
 * The lender must pass the borrower's public key, which the lender also signs.
 */
export function signTerms(role: SignerRole, termsBytes: Uint8Array, keys: KeyPair, borrowerKey?: Uint8Array): SignatureMessage {
  if (role === "lender" && !isKey(borrowerKey)) {
    throw new AgreementError("out-of-range", "The lender signs the borrower's 32-byte public key too.");
  }
  const hash = termsHash(termsBytes);
  return {
    role,
    hashPrefix: hash.slice(0, HASH_PREFIX_BYTES),
    publicKey: keys.publicKey.slice(),
    signature: ed25519.sign(signedBytes(role, hash, borrowerKey), keys.secretKey),
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** Checks a signature message against terms (and, for the lender, the borrower's key). */
export function verifyTermsSignature(message: SignatureMessage, termsBytes: Uint8Array, borrowerKey?: Uint8Array): boolean {
  const hash = termsHash(termsBytes);
  if (!sameBytes(message.hashPrefix, hash.subarray(0, HASH_PREFIX_BYTES))) return false;
  if (message.role === "lender" && !isKey(borrowerKey)) return false;
  if (!isKey(message.publicKey) || message.signature.length !== SIGNATURE_BYTES) return false;
  try {
    // Strict RFC 8032 verification: one valid signature per message and key.
    return ed25519.verify(message.signature, signedBytes(message.role, hash, borrowerKey), message.publicKey, { zip215: false });
  } catch {
    return false;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    throw new AgreementError("bad-record", "The record isn't valid base64url.");
  }
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const SIGNATURES_BYTES = 2 * (PUBLIC_KEY_BYTES + SIGNATURE_BYTES);

/** "CHIRP1:" + base64url(terms + borrower key + borrower signature + lender key + lender signature). */
export function exportRecord(agreement: SignedAgreement): string {
  const parts = [agreement.termsBytes, agreement.borrowerKey, agreement.borrowerSignature, agreement.lenderKey, agreement.lenderSignature];
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return RECORD_PREFIX + toBase64Url(bytes);
}

/** Parses a CHIRP1 record without checking signatures. Throws AgreementError. */
export function importRecord(text: string): SignedAgreement {
  const trimmed = text.trim();
  if (!trimmed.startsWith(RECORD_PREFIX)) throw new AgreementError("bad-record", `A record starts with "${RECORD_PREFIX}".`);
  const bytes = fromBase64Url(trimmed.slice(RECORD_PREFIX.length));
  // The terms message's length follows from its two name-length bytes.
  const lenderLength = bytes[29] ?? 0;
  const borrowerLength = bytes[30 + lenderLength] ?? 0;
  const termsLength = TERMS_FIXED_BYTES + lenderLength + borrowerLength;
  if (lenderLength > MAX_NAME_BYTES || borrowerLength > MAX_NAME_BYTES || bytes.length !== termsLength + SIGNATURES_BYTES) {
    throw new AgreementError("bad-record", "The record has the wrong length.");
  }
  const termsBytes = bytes.slice(0, termsLength);
  const terms = decodeTerms(termsBytes);
  let offset = termsLength;
  const take = (length: number) => bytes.slice(offset, (offset += length));
  return {
    terms,
    termsBytes,
    borrowerKey: take(PUBLIC_KEY_BYTES),
    borrowerSignature: take(SIGNATURE_BYTES),
    lenderKey: take(PUBLIC_KEY_BYTES),
    lenderSignature: take(SIGNATURE_BYTES),
  };
}

/** Parses (if given text) and checks both signatures. Never throws. */
export function verifySignedAgreement(record: string | SignedAgreement): VerifyResult {
  let agreement: SignedAgreement;
  try {
    const parsed = typeof record === "string" ? importRecord(record) : record;
    // The signed bytes are the source of truth, never a separately supplied `terms` object.
    agreement = { ...parsed, terms: decodeTerms(parsed.termsBytes) };
  } catch {
    // Plain words on screen: the technical reason isn't useful to the person checking.
    return {
      ok: false,
      code: "malformed",
      en: "This isn't a complete, unchanged Chirp record. It may have been edited or cut short.",
      th: "ข้อมูลนี้ไม่ใช่บันทึกสัญญา Chirp ที่ครบถ้วนและไม่ถูกแก้ไข อาจถูกแก้ไขหรือขาดหายไปบางส่วน",
    };
  }
  if (sameBytes(agreement.borrowerKey, agreement.lenderKey)) {
    return { ok: false, code: "same-key", en: "The same phone signed as both lender and borrower.", th: "โทรศัพท์เครื่องเดียวกันลงนามทั้งในฐานะผู้ให้กู้และผู้กู้" };
  }
  const hashPrefix = termsHash(agreement.termsBytes).slice(0, HASH_PREFIX_BYTES);
  const borrowerOk = verifyTermsSignature(
    { role: "borrower", hashPrefix, publicKey: agreement.borrowerKey, signature: agreement.borrowerSignature },
    agreement.termsBytes,
  );
  if (!borrowerOk) {
    return { ok: false, code: "borrower-signature", en: "The borrower's signature doesn't match these terms.", th: "ลายเซ็นของผู้กู้ไม่ตรงกับเงื่อนไขนี้" };
  }
  const lenderOk = verifyTermsSignature(
    { role: "lender", hashPrefix, publicKey: agreement.lenderKey, signature: agreement.lenderSignature },
    agreement.termsBytes,
    agreement.borrowerKey,
  );
  if (!lenderOk) {
    return { ok: false, code: "lender-signature", en: "The lender's signature doesn't match these terms.", th: "ลายเซ็นของผู้ให้กู้ไม่ตรงกับเงื่อนไขนี้" };
  }
  return { ok: true, agreement, matchCode: matchCode(agreement.termsBytes) };
}
