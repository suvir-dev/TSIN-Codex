import { describe, expect, it } from "vitest";
import { CHECKSUM_BYTES, MAX_PAYLOAD_BYTES, ProtocolError, crc16CcittFalse, decodeMessage, encodeMessage } from "./protocol";

function expectProtocolError(action: () => unknown, code: ProtocolError["code"]): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ProtocolError(${code}).`);
}

describe("message rules", () => {
  it("uses the standard CRC-16/CCITT-FALSE check value", () => {
    expect(crc16CcittFalse(new TextEncoder().encode("123456789"))).toBe(0x29b1);
  });

  it("appends a big-endian CRC-16 of the UTF-8 text", () => {
    const payload = encodeMessage("hi");
    const crc = crc16CcittFalse(new Uint8Array([0x68, 0x69]));
    expect(Array.from(payload)).toEqual([0x68, 0x69, crc >>> 8, crc & 0xff]);
  });

  it("round-trips text including multibyte UTF-8", () => {
    const message = "Hello — Chirp says hi 🐦";
    expect(decodeMessage(encodeMessage(message))).toBe(message);
  });

  it("accepts the 128-byte boundary and rejects 129 bytes, staying under ggwave's 140-byte limit", () => {
    expect(MAX_PAYLOAD_BYTES).toBe(128);
    expect(encodeMessage("x".repeat(128)).length).toBe(128 + CHECKSUM_BYTES);
    expect(encodeMessage("🌙".repeat(32)).length).toBe(128 + CHECKSUM_BYTES);
    expect(128 + CHECKSUM_BYTES).toBeLessThanOrEqual(140);
    expectProtocolError(() => encodeMessage("x".repeat(129)), "message-too-long");
  });

  it("rejects empty messages and unpaired surrogates before sending", () => {
    expectProtocolError(() => encodeMessage(""), "empty-message");
    expectProtocolError(() => encodeMessage("\ud800"), "invalid-utf8");
  });

  it("rejects any corrupted byte instead of showing wrong text", () => {
    const payload = encodeMessage("meet at noon");
    for (let i = 0; i < payload.length; i += 1) {
      const damaged = payload.slice();
      damaged[i] ^= 0x20;
      expectProtocolError(() => decodeMessage(damaged), "checksum-mismatch");
    }
  });

  it("rejects payloads that are too short, too long, or not UTF-8", () => {
    expectProtocolError(() => decodeMessage(new Uint8Array(2)), "frame-not-found");
    expectProtocolError(() => decodeMessage(new Uint8Array(131)), "frame-not-found");
    const invalid = new Uint8Array([0xc3, 0x28, 0, 0]);
    const crc = crc16CcittFalse(invalid.subarray(0, 2));
    invalid[2] = crc >>> 8;
    invalid[3] = crc & 0xff;
    expectProtocolError(() => decodeMessage(invalid), "invalid-utf8");
  });
});
