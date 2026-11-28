/**
 * Message rules shared by sender and receiver. ggwave
 * carries the bytes, adds its own framing, and corrects errors with
 * Reed–Solomon codes. Reed–Solomon can still return wrong bytes when a
 * transmission is damaged beyond what it can repair (seen on a real speaker-
 * to-microphone recording), so Chirp appends a CRC-16 and rejects any payload
 * whose checksum does not match.
 *
 * Payload sent through ggwave: 1–128 bytes + CRC-16/CCITT-FALSE of those
 * bytes, most-significant byte first. The bytes are either UTF-8 text or a
 * binary agreement message. Binary messages start with 0xF5, which never
 * occurs in valid UTF-8, so the two can't be mistaken for each other.
 */

/** Byte limit for text or data; with the 2-byte checksum the payload stays under ggwave's 140 bytes. */
export const MAX_PAYLOAD_BYTES = 128;
export const CHECKSUM_BYTES = 2;
/** First byte of every binary (agreement) payload. Never valid in UTF-8. */
export const DATA_MARKER = 0xf5;

/** A received payload: text, or binary data starting with DATA_MARKER. */
export type DecodedPayload = { kind: "text"; text: string } | { kind: "data"; bytes: Uint8Array };

export type ProtocolErrorCode =
  | "empty-message"
  | "message-too-long"
  | "invalid-utf8"
  | "invalid-data"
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

/** Appends the CRC-16 to bytes already checked for length. */
function withChecksum(bytes: Uint8Array): Uint8Array {
  const payload = new Uint8Array(bytes.length + CHECKSUM_BYTES);
  payload.set(bytes);
  const crc = crc16CcittFalse(bytes);
  payload[bytes.length] = crc >>> 8;
  payload[bytes.length + 1] = crc & 0xff;
  return payload;
}

/** Validates 1–128 bytes of binary data starting with DATA_MARKER and returns them + CRC-16. */
export function encodePayload(bytes: Uint8Array): Uint8Array {
  if (bytes.length === 0) {
    throw new ProtocolError("empty-message", "There is no data to send.");
  }
  if (bytes.length > MAX_PAYLOAD_BYTES) {
    throw new ProtocolError("message-too-long", `Data must be ${MAX_PAYLOAD_BYTES} bytes or fewer.`);
  }
  if (bytes[0] !== DATA_MARKER) {
    throw new ProtocolError("invalid-data", "Binary data must start with 0xF5 so it can't be mistaken for text.");
  }
  return withChecksum(bytes);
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
  return withChecksum(utf8);
}

/** Checks the CRC-16 and returns the bytes it covers. */
function checkedBody(payload: Uint8Array): Uint8Array {
  const length = payload.length - CHECKSUM_BYTES;
  if (length < 1 || length > MAX_PAYLOAD_BYTES) {
    throw new ProtocolError("frame-not-found", "The received message has an invalid length.");
  }
  const body = payload.subarray(0, length);
  const received = (payload[length] << 8) | payload[length + 1];
  if (crc16CcittFalse(body) !== received) {
    throw new ProtocolError("checksum-mismatch", "A message was heard but failed its checksum, so it was not shown.");
  }
  return body;
}

function decodeText(body: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new ProtocolError("invalid-utf8", "The received message is not valid UTF-8 text.");
  }
}

/** Checks the CRC-16 and returns the text, or the binary data when it starts with DATA_MARKER. */
export function decodePayload(payload: Uint8Array): DecodedPayload {
  const body = checkedBody(payload);
  if (body[0] === DATA_MARKER) return { kind: "data", bytes: body.slice() };
  return { kind: "text", text: decodeText(body) };
}

/** Checks the CRC-16 and turns the received payload back into text. Binary data is rejected as invalid UTF-8. */
export function decodeMessage(payload: Uint8Array): string {
  return decodeText(checkedBody(payload));
}
