import { describe, expect, it } from "vitest";
import { dayFromUnixSeconds, type RedFlagId, type TermsInput } from "./types";
import { findRedFlags, formatRate, LEGAL_YEARLY_RATE_CAP, yearlyInterestRate } from "./red-flags";

const CREATED_AT = 1_700_000_000;
const CREATED_DAY = dayFromUnixSeconds(CREATED_AT);

function makeTerms(overrides: Partial<TermsInput> = {}): TermsInput {
  return {
    lenderName: "Somchai",
    borrowerName: "Mali",
    amount: 1_000,
    instalments: 1,
    perInstalment: 1_000,
    daysBetween: 365,
    firstDueDate: CREATED_DAY + 8,
    lateFee: 0,
    ...overrides,
  };
}

function hasFlag(terms: TermsInput, id: RedFlagId, createdAt = CREATED_AT): boolean {
  return findRedFlags(terms, createdAt).some((flag) => flag.id === id);
}

describe("yearlyInterestRate", () => {
  it("solves hand-checked one- and two-instalment loans", () => {
    expect(yearlyInterestRate(makeTerms({ amount: 1_000, perInstalment: 1_100 }))).toBeCloseTo(0.1, 12);
    expect(yearlyInterestRate(makeTerms({ amount: 1_100, instalments: 2, perInstalment: 720 }))).toBeCloseTo(0.2, 12);
  });

  it("annualises by the instalment interval and handles 120 instalments", () => {
    const terms = makeTerms({ amount: 50_000, instalments: 120, perInstalment: 1_000, daysBetween: 30 });
    const monthly = yearlyInterestRate(terms);
    const annualPeriod = yearlyInterestRate({ ...terms, daysBetween: 365 });
    expect(monthly).toBeGreaterThan(0);
    expect(monthly).toBeCloseTo((annualPeriod * 365) / 30, 10);
  });

  it("returns zero when total repayment is not greater than the amount lent", () => {
    expect(yearlyInterestRate(makeTerms({ amount: 1_000, instalments: 2, perInstalment: 500 }))).toBe(0);
    expect(yearlyInterestRate(makeTerms({ amount: 1_001, instalments: 2, perInstalment: 500 }))).toBe(0);
  });

  it("doubles the bracket for very high rates and remains finite", () => {
    const rate = yearlyInterestRate(makeTerms({ amount: 1, perInstalment: 10_000_000 }));
    expect(rate).toBeCloseTo(9_999_999, 5);
    expect(Number.isFinite(rate)).toBe(true);
  });

  it("rejects invalid rate inputs", () => {
    for (const invalid of [
      { amount: 0 },
      { amount: 1.5 },
      { instalments: 0 },
      { instalments: 121 },
      { perInstalment: 0 },
      { perInstalment: Number.NaN },
      { daysBetween: 0 },
      { daysBetween: 366 },
    ]) {
      expect(() => yearlyInterestRate(makeTerms(invalid))).toThrow(RangeError);
    }
  });
});

describe("formatRate", () => {
  it("rounds a fraction to one decimal percent", () => {
    expect(formatRate(0)).toBe("0.0%");
    expect(formatRate(0.365)).toBe("36.5%");
    expect(formatRate(0.3656)).toBe("36.6%");
  });

  it("rejects invalid rates", () => {
    for (const invalid of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, 1e306]) {
      expect(() => formatRate(invalid)).toThrow(RangeError);
    }
  });
});

describe("findRedFlags", () => {
  it("does not flag exactly 15%, but flags a rate above the cap", () => {
    expect(hasFlag(makeTerms({ perInstalment: 1_149 }), "interest-above-cap")).toBe(false);
    expect(yearlyInterestRate(makeTerms({ perInstalment: 1_150 }))).toBeCloseTo(LEGAL_YEARLY_RATE_CAP, 12);
    expect(hasFlag(makeTerms({ perInstalment: 1_150 }), "interest-above-cap")).toBe(false);
    expect(hasFlag(makeTerms({ perInstalment: 1_160 }), "interest-above-cap")).toBe(true);
  });

  it("flags total repayment at 1.5x but not below it", () => {
    expect(hasFlag(makeTerms({ perInstalment: 1_499 }), "total-repaid-high")).toBe(false);
    expect(hasFlag(makeTerms({ perInstalment: 1_500 }), "total-repaid-high")).toBe(true);
  });

  it("flags a first due date at seven days, but not eight days", () => {
    expect(hasFlag(makeTerms({ firstDueDate: CREATED_DAY + 6 }), "first-payment-soon")).toBe(true);
    expect(hasFlag(makeTerms({ firstDueDate: CREATED_DAY + 7 }), "first-payment-soon")).toBe(true);
    expect(hasFlag(makeTerms({ firstDueDate: CREATED_DAY + 8 }), "first-payment-soon")).toBe(false);
  });

  it("flags a late fee over 10% of one instalment, but not exactly 10%", () => {
    expect(hasFlag(makeTerms({ lateFee: 99 }), "late-fee-high")).toBe(false);
    expect(hasFlag(makeTerms({ lateFee: 100 }), "late-fee-high")).toBe(false);
    expect(hasFlag(makeTerms({ lateFee: 101 }), "late-fee-high")).toBe(true);
  });

  it("returns every flag in the specified order with numbered Thai and English text", () => {
    const flags = findRedFlags(makeTerms({ perInstalment: 2_000, firstDueDate: CREATED_DAY + 7, lateFee: 201 } ), CREATED_AT);
    expect(flags.map((flag) => flag.id)).toEqual([
      "interest-above-cap",
      "total-repaid-high",
      "first-payment-soon",
      "late-fee-high",
    ]);
    for (const flag of flags) {
      expect(flag.th).toMatch(/\d/);
      expect(flag.en).toMatch(/\d/);
    }
  });

  it("uses the UTC creation day and rejects invalid dates or loan terms", () => {
    const tomorrow = makeTerms({ firstDueDate: CREATED_DAY + 1 });
    expect(hasFlag(tomorrow, "first-payment-soon", CREATED_AT + 86_399)).toBe(true);
    expect(() => findRedFlags(makeTerms(), 0)).toThrow(RangeError);
    expect(() => findRedFlags(makeTerms(), 1.5)).toThrow(RangeError);
    expect(() => findRedFlags(makeTerms(), 0x1_0000_0000)).toThrow(RangeError);
    expect(() => findRedFlags(makeTerms({ firstDueDate: 0 }), CREATED_AT)).toThrow(RangeError);
    expect(() => findRedFlags(makeTerms({ lateFee: 65_536 }), CREATED_AT)).toThrow(RangeError);
  });
});
