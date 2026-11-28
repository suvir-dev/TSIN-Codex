import { describe, expect, it } from "vitest";
import { decodeAgreementMessage, decodeSignature, decodeTerms, encodeSignature, encodeTerms, isAgreementPayload } from "./record";
import { AgreementError, MAX_TERMS_BYTES, SIGNATURE_MESSAGE_BYTES } from "./types";
import type { SignatureMessage, Terms } from "./types";

const sample = (overrides: Partial<Terms> = {}): Terms => ({
  agreementId: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
  createdAt: 1_795_000_000,
  amount: 5_000,
  instalments: 3,
  perInstalment: 1_800,
  daysBetween: 30,
  firstDueDate: 20_792,
  lateFee: 100,
  lenderName: "Somchai",
  borrowerName: "สมหญิง",
  ...overrides,
});

/** The AgreementError code a call throws, or "none". */
function errorCode(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof AgreementError ? error.code : `not an AgreementError: ${String(error)}`;
  }
  return "none";
}

/** A valid encoding with some bytes overwritten. */
function patched(at: number, ...values: number[]): Uint8Array {
  const bytes = encodeTerms(sample());
  bytes.set(values, at);
  return bytes;
}

/** Builds a terms message by hand, with raw name bytes. */
function rawTerms(lender: Uint8Array, borrower: Uint8Array): Uint8Array {
  const head = encodeTerms(sample()).subarray(0, 29);
  return Uint8Array.from([...head, lender.length, ...lender, borrower.length, ...borrower]);
}
const utf8 = (text: string) => new TextEncoder().encode(text);

describe("terms message", () => {
  it("follows the byte layout, big-endian", () => {
    const bytes = encodeTerms(sample());
    const view = new DataView(bytes.buffer);
    expect(bytes.length).toBe(31 + 7 + 18);
    expect([bytes[0], bytes[1]]).toEqual([0xf5, 0x01]);
    expect([...bytes.subarray(2, 10)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(view.getUint32(10)).toBe(1_795_000_000);
    expect(view.getUint32(14)).toBe(5_000);
    expect(bytes[18]).toBe(3);
    expect(view.getUint32(19)).toBe(1_800);
    expect(view.getUint16(23)).toBe(30);
    expect(view.getUint16(25)).toBe(20_792);
    expect(view.getUint16(27)).toBe(100);
    expect(bytes[29]).toBe(7);
    expect(new TextDecoder().decode(bytes.subarray(30, 37))).toBe("Somchai");
    expect(bytes[37]).toBe(18);
    expect(new TextDecoder().decode(bytes.subarray(38))).toBe("สมหญิง");
  });

  it("round-trips, with exactly one encoding per agreement", () => {
    const bytes = encodeTerms(sample());
    expect(decodeTerms(bytes)).toEqual(sample());
    expect(encodeTerms(decodeTerms(bytes))).toEqual(bytes);
  });

  it("accepts 30-byte names (91 bytes in all) and rejects 31-byte names", () => {
    const thirty = "a".repeat(30);
    const max = encodeTerms(sample({ lenderName: thirty, borrowerName: thirty }));
    expect(max.length).toBe(MAX_TERMS_BYTES);
    expect(decodeTerms(max).borrowerName).toBe(thirty);
    expect(errorCode(() => encodeTerms(sample({ lenderName: "a".repeat(31) })))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(rawTerms(utf8("a".repeat(31)), utf8("b".repeat(29)))))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(rawTerms(utf8("a".repeat(31)), utf8("b".repeat(30)))))).toBe("bad-length");
  });

  it("measures Thai names in UTF-8 bytes", () => {
    const tenThai = "ก".repeat(10);
    expect(decodeTerms(encodeTerms(sample({ borrowerName: tenThai }))).borrowerName).toBe(tenThai);
    expect(errorCode(() => encodeTerms(sample({ borrowerName: "ก".repeat(11) })))).toBe("out-of-range");
  });

  it("rejects every out-of-range field when encoding", () => {
    const cases: Array<Partial<Terms>> = [
      { amount: 0 }, { amount: 10_000_001 }, { amount: 1.5 },
      { instalments: 0 }, { instalments: 121 },
      { perInstalment: 0 }, { perInstalment: 10_000_001 },
      { daysBetween: 0 }, { daysBetween: 366 },
      { firstDueDate: 0 }, { firstDueDate: 65_536 },
      { lateFee: -1 }, { lateFee: 65_536 },
      { createdAt: 0 }, { createdAt: 2 ** 32 },
      { agreementId: new Uint8Array(7) },
      { lenderName: "   " }, { borrowerName: "" },
    ];
    for (const overrides of cases) {
      expect([overrides, errorCode(() => encodeTerms(sample(overrides)))]).toEqual([overrides, "out-of-range"]);
    }
    for (const max of [{ amount: 10_000_000 }, { instalments: 120 }, { daysBetween: 365 }, { lateFee: 65_535 }, { lateFee: 0 }]) {
      expect(decodeTerms(encodeTerms(sample(max)))).toMatchObject(max);
    }
  });

  it("rejects every out-of-range field when decoding", () => {
    expect(errorCode(() => decodeTerms(patched(10, 0, 0, 0, 0)))).toBe("out-of-range"); // created at 0
    expect(errorCode(() => decodeTerms(patched(14, 0, 0, 0, 0)))).toBe("out-of-range"); // amount 0
    expect(errorCode(() => decodeTerms(patched(14, 0x00, 0x98, 0x96, 0x81)))).toBe("out-of-range"); // 10,000,001
    expect(errorCode(() => decodeTerms(patched(18, 0)))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(patched(18, 121)))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(patched(19, 0, 0, 0, 0)))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(patched(19, 0xff, 0xff, 0xff, 0xff)))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(patched(23, 0, 0)))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(patched(23, 0x01, 0x6e)))).toBe("out-of-range"); // 366 days
    expect(errorCode(() => decodeTerms(patched(25, 0, 0)))).toBe("out-of-range");
    expect(errorCode(() => decodeTerms(rawTerms(new Uint8Array(0), utf8("Bo"))))).toBe("out-of-range"); // empty name
  });

  it("normalises names when encoding, and rejects names that aren't canonical when decoding", () => {
    const decomposed = "René";
    expect(decodeTerms(encodeTerms(sample({ lenderName: `  ${decomposed} \n` }))).lenderName).toBe("René");
    expect(errorCode(() => decodeTerms(rawTerms(utf8(" Somchai"), utf8("B"))))).toBe("bad-name");
    expect(errorCode(() => decodeTerms(rawTerms(utf8(decomposed), utf8("B"))))).toBe("bad-name");
    expect(errorCode(() => decodeTerms(rawTerms(utf8("A\u0007B"), utf8("B"))))).toBe("bad-name");
    expect(errorCode(() => encodeTerms(sample({ borrowerName: "A\nB" })))).toBe("bad-name");
  });

  it("rejects invalid UTF-8, wrong marker or type, and wrong lengths", () => {
    expect(errorCode(() => decodeTerms(rawTerms(Uint8Array.from([0x41, 0xff, 0x42]), utf8("B"))))).toBe("bad-utf8");
    expect(errorCode(() => decodeTerms(rawTerms(Uint8Array.from([0xe0, 0xb8]), utf8("B"))))).toBe("bad-utf8");
    expect(errorCode(() => decodeTerms(patched(0, 0xf4)))).toBe("bad-marker");
    expect(errorCode(() => decodeTerms(patched(1, 0x02)))).toBe("bad-type");
    const bytes = encodeTerms(sample());
    expect(errorCode(() => decodeTerms(bytes.slice(0, -1)))).toBe("bad-length");
    expect(errorCode(() => decodeTerms(Uint8Array.from([...bytes, 0x41])))).toBe("bad-length");
    expect(errorCode(() => decodeTerms(bytes.slice(0, 20)))).toBe("bad-length");
    expect(errorCode(() => decodeTerms(patched(29, 30)))).toBe("bad-length"); // lender length points past the end
  });

  it("never decodes a corrupted message as the same agreement", () => {
    const bytes = encodeTerms(sample());
    for (let i = 0; i < bytes.length; i += 1) {
      const corrupted = bytes.slice();
      corrupted[i] ^= 0x01;
      let decoded: Terms | null = null;
      try {
        decoded = decodeTerms(corrupted);
      } catch (error) {
        expect(error).toBeInstanceOf(AgreementError);
      }
      if (decoded) expect(encodeTerms(decoded)).not.toEqual(bytes);
    }
  });
});

describe("signature message", () => {
  const signature = (role: SignatureMessage["role"]): SignatureMessage => ({
    role,
    hashPrefix: Uint8Array.from({ length: 16 }, (_, i) => i),
    publicKey: Uint8Array.from({ length: 32 }, (_, i) => 100 + i),
    signature: Uint8Array.from({ length: 64 }, (_, i) => 255 - i),
  });

  it("round-trips borrower and lender signatures in 114 bytes", () => {
    for (const role of ["borrower", "lender"] as const) {
      const bytes = encodeSignature(signature(role));
      expect(bytes.length).toBe(SIGNATURE_MESSAGE_BYTES);
      expect([bytes[0], bytes[1]]).toEqual([0xf5, role === "borrower" ? 0x02 : 0x03]);
      expect([...bytes.subarray(2, 18)]).toEqual([...signature(role).hashPrefix]);
      expect(decodeSignature(bytes)).toEqual(signature(role));
    }
  });

  it("rejects wrong lengths, markers and types", () => {
    const bytes = encodeSignature(signature("borrower"));
    expect(errorCode(() => decodeSignature(bytes.slice(0, -1)))).toBe("bad-length");
    expect(errorCode(() => decodeSignature(Uint8Array.from([...bytes, 0])))).toBe("bad-length");
    const wrongType = bytes.slice();
    wrongType[1] = 0x04;
    expect(errorCode(() => decodeSignature(wrongType))).toBe("bad-type");
    const wrongMarker = bytes.slice();
    wrongMarker[0] = 0x00;
    expect(errorCode(() => decodeSignature(wrongMarker))).toBe("bad-marker");
    expect(errorCode(() => encodeSignature({ ...signature("lender"), hashPrefix: new Uint8Array(15) }))).toBe("out-of-range");
    expect(errorCode(() => encodeSignature({ ...signature("lender"), signature: new Uint8Array(63) }))).toBe("out-of-range");
  });
});

describe("any agreement message", () => {
  it("dispatches on the type byte", () => {
    const terms = encodeTerms(sample());
    expect(decodeAgreementMessage(terms)).toMatchObject({ type: "terms", terms: sample(), bytes: terms });
    const signature = encodeSignature({
      role: "lender",
      hashPrefix: new Uint8Array(16),
      publicKey: new Uint8Array(32),
      signature: new Uint8Array(64),
    });
    expect(decodeAgreementMessage(signature)).toMatchObject({ type: "signature", signature: { role: "lender" } });
    expect(errorCode(() => decodeAgreementMessage(Uint8Array.from([0xf5, 0x09, 0, 0])))).toBe("bad-type");
    expect(errorCode(() => decodeAgreementMessage(utf8("hello")))).toBe("bad-marker");
    expect(errorCode(() => decodeAgreementMessage(Uint8Array.from([0xf5])))).toBe("bad-length");
    expect(isAgreementPayload(terms)).toBe(true);
    expect(isAgreementPayload(utf8("hi"))).toBe(false);
    expect(isAgreementPayload(new Uint8Array(0))).toBe(false);
  });
});
