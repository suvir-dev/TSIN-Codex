import { describe, expect, it } from "vitest";
import { CHECKSUM_BYTES, crc16CcittFalse, DATA_MARKER, decodeMessage, decodePayload, encodeMessage, encodePayload, MAX_PAYLOAD_BYTES, ProtocolError } from "./protocol";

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

describe("binary payloads", () => {
  const data = (...rest: number[]) => Uint8Array.from([DATA_MARKER, ...rest]);
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it("round-trips every byte value", () => {
    // 0xF5 plus 127 more bytes per payload: three payloads cover all 256 values.
    for (const body of [range(0x00, 0x7e), range(0x7f, 0xfd), range(0xfe, 0xff)]) {
      const bytes = data(...body);
      expect(decodePayload(encodePayload(bytes))).toEqual({ kind: "data", bytes });
    }
  });

  it("keeps runs of 0x00 and 0xFF intact", () => {
    for (const fill of [0x00, 0xff]) {
      const bytes = data(...new Array(60).fill(fill));
      expect(decodePayload(encodePayload(bytes))).toEqual({ kind: "data", bytes });
    }
  });

  it("allows exactly 128 bytes and rejects 129", () => {
    const max = data(...new Array(127).fill(0x42));
    expect(encodePayload(max)).toHaveLength(MAX_PAYLOAD_BYTES + CHECKSUM_BYTES);
    expect(decodePayload(encodePayload(max))).toEqual({ kind: "data", bytes: max });
    expect(() => encodePayload(data(...new Array(128).fill(0x42)))).toThrow(
      expect.objectContaining({ code: "message-too-long" }),
    );
  });

  it("only sends data that starts with the 0xF5 marker", () => {
    expect(() => encodePayload(new Uint8Array(0))).toThrow(expect.objectContaining({ code: "empty-message" }));
    expect(() => encodePayload(Uint8Array.from([0x41, 0x42]))).toThrow(expect.objectContaining({ code: "invalid-data" }));
  });

  it("rejects corrupted and truncated payloads", () => {
    const payload = encodePayload(data(1, 2, 3, 4, 5, 6, 7, 8));
    for (let i = 0; i < payload.length; i += 1) {
      const corrupted = payload.slice();
      corrupted[i] ^= 0x10;
      expect(() => decodePayload(corrupted)).toThrow(expect.objectContaining({ code: "checksum-mismatch" }));
    }
    expect(() => decodePayload(payload.slice(0, -1))).toThrow(expect.objectContaining({ code: "checksum-mismatch" }));
    expect(() => decodePayload(payload.slice(0, 2))).toThrow(expect.objectContaining({ code: "frame-not-found" }));
  });

  it("leaves text messages unchanged, and keeps text and data apart", () => {
    const text = "สวัสดี hello";
    expect(decodePayload(encodeMessage(text))).toEqual({ kind: "text", text });
    expect(decodeMessage(encodeMessage(text))).toBe(text);
    // A data payload is never mistaken for text by the text-only decoder.
    expect(() => decodeMessage(encodePayload(data(0x68, 0x69)))).toThrow(expect.objectContaining({ code: "invalid-utf8" }));
  });

  it("relies on 0xF5 never starting valid UTF-8", () => {
    for (let lead = 0xf5; lead <= 0xff; lead += 1) {
      expect(() => new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from([lead, 0x80, 0x80, 0x80]))).toThrow();
    }
  });
});
