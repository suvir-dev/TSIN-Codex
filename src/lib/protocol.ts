/**
 * Message rules shared by sender and receiver. ggwave
 * carries the bytes, adds its own framing, and corrects errors with
 * Reed–Solomon codes. Reed–Solomon can still return wrong bytes when a
 * transmission is damaged beyond what it can repair (seen on a real speaker-
 * to-microphone recording), so Chirp appends a CRC-16 and rejects any payload
 * whose checksum does not match.
 *
 * Payload sent through ggwave: UTF-8 text (1–128 bytes) + CRC-16/CCITT-FALSE
 * of that text, most-significant byte first.
 */

/** Text limit; with the 2-byte checksum the payload stays under ggwave's 140 bytes. */
export const MAX_PAYLOAD_BYTES = 128;
export const CHECKSUM_BYTES = 2;

export type ProtocolErrorCode =
  | "empty-message"
  | "message-too-long"
  | "invalid-utf8"
  | "checksum-mismatch"
  | "frame-not-found"
  | "invalid-sample-rate"
  | "invalid-profile"
  | "codec-unavailable";

export class ProtocolError extends Error {
  constructor(
    readonly code: ProtocolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

/** CRC-16/CCITT-FALSE: poly 0x1021, init 0xffff, no reflection, xorout 0. */
export function crc16CcittFalse(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** Validates non-empty text of at most 128 UTF-8 bytes and returns text + CRC-16. */
export function encodeMessage(text: string): Uint8Array {
  const utf8 = new TextEncoder().encode(text);
  if (new TextDecoder("utf-8", { fatal: true }).decode(utf8) !== text) {
    throw new ProtocolError("invalid-utf8", "The message contains an unpaired Unicode surrogate.");
  }
  if (utf8.length === 0) {
    throw new ProtocolError("empty-message", "Enter a message before sending.");
  }
  if (utf8.length > MAX_PAYLOAD_BYTES) {
    throw new ProtocolError("message-too-long", `Messages must be ${MAX_PAYLOAD_BYTES} UTF-8 bytes or fewer.`);
  }
  const payload = new Uint8Array(utf8.length + CHECKSUM_BYTES);
  payload.set(utf8);
  const crc = crc16CcittFalse(utf8);
  payload[utf8.length] = crc >>> 8;
  payload[utf8.length + 1] = crc & 0xff;
  return payload;
}

/** Checks the CRC-16 and turns the received payload back into text. */
export function decodeMessage(payload: Uint8Array): string {
  const textLength = payload.length - CHECKSUM_BYTES;
  if (textLength < 1 || textLength > MAX_PAYLOAD_BYTES) {
    throw new ProtocolError("frame-not-found", "The received message has an invalid length.");
  }
  const text = payload.subarray(0, textLength);
  const received = (payload[textLength] << 8) | payload[textLength + 1];
  if (crc16CcittFalse(text) !== received) {
    throw new ProtocolError("checksum-mismatch", "A message was heard but failed its checksum, so it was not shown.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(text);
  } catch {
    throw new ProtocolError("invalid-utf8", "The received message is not valid UTF-8 text.");
  }
}
