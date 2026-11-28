import { describe, expect, it } from "vitest";
import { MAX_TERMS_BYTES, MIN_TERMS_BYTES, SIGNATURE_MESSAGE_BYTES, dayFromIsoDate, dueDays, isoDateFromDay, normaliseName, toHex, totalRepaid, utf8Length } from "./types";

describe("agreement constants and helpers", () => {
  it("match the spec's sizes", () => {
    expect(MIN_TERMS_BYTES).toBe(33);
    expect(MAX_TERMS_BYTES).toBe(91);
    expect(SIGNATURE_MESSAGE_BYTES).toBe(114);
  });

  it("normalises names and measures them in UTF-8 bytes", () => {
    expect(normaliseName("  Somchai \n")).toBe("Somchai");
    expect(normaliseName("é")).toBe("é");
    expect(utf8Length("สมชาย")).toBe(15);
  });

  it("converts dates to days since 1970 and back", () => {
    expect(dayFromIsoDate("1970-01-02")).toBe(1);
    expect(dayFromIsoDate("2026-12-05")).toBe(20_792);
    expect(isoDateFromDay(20_792)).toBe("2026-12-05");
    expect(dayFromIsoDate("2026-02-30")).toBeNull();
    expect(dayFromIsoDate("5/12/2026")).toBeNull();
  });

  it("lists due dates and totals", () => {
    const terms = { lenderName: "A", borrowerName: "B", amount: 5_000, instalments: 3, perInstalment: 1_800, daysBetween: 30, firstDueDate: 100, lateFee: 0 };
    expect(dueDays(terms)).toEqual([100, 130, 160]);
    expect(totalRepaid(terms)).toBe(5_400);
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe("000fff");
  });
});
