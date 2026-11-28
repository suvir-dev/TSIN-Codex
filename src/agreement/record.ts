/**
 * Terms and signature messages: bytes on the wire to typed values and back.
 * Owner: lead (L2b). See docs/agreement.md for the byte layout.
 */
import { notImplemented } from "./not-implemented";
import type { AgreementMessage, SignatureMessage, Terms } from "./types";

/** True when a decoded payload is an agreement message (byte 0 is 0xF5). */
export function isAgreementPayload(bytes: Uint8Array): boolean {
  throw notImplemented("isAgreementPayload", bytes);
}

/** Encodes terms as a terms message. Names are trimmed and NFC-normalised first. Throws AgreementError. */
export function encodeTerms(terms: Terms): Uint8Array {
  throw notImplemented("encodeTerms", terms);
}

/** Decodes a terms message, rejecting anything outside the spec. Throws AgreementError. */
export function decodeTerms(bytes: Uint8Array): Terms {
  throw notImplemented("decodeTerms", bytes);
}

/** Encodes a 114-byte signature message. Throws AgreementError. */
export function encodeSignature(message: SignatureMessage): Uint8Array {
  throw notImplemented("encodeSignature", message);
}

/** Decodes a signature message. Throws AgreementError. */
export function decodeSignature(bytes: Uint8Array): SignatureMessage {
  throw notImplemented("decodeSignature", bytes);
}

/** Decodes any agreement message by its type byte. Throws AgreementError. */
export function decodeAgreementMessage(bytes: Uint8Array): AgreementMessage {
  throw notImplemented("decodeAgreementMessage", bytes);
}
