import { describe, expect, it } from "vitest";
import { dayFromIsoDate } from "./types";
import { buildTerms, defaultFirstDueDate, interestFromTerms, toScheduleInput } from "./schedule";
import type { ScheduleInput } from "./schedule";

const BASE: ScheduleInput = {
  lenderName: "Somchai",
  borrowerName: "Mali",
  amount: 5_000,
  ratePercent: 12,
  rateUnit: "year",
  repayLength: 10,
  repayUnit: "weeks",
  frequency: "weekly",
  firstDueDate: dayFromIsoDate("2026-12-05")!,
  lateFee: 25,
};

describe("buildTerms", () => {
  it("rounds each payment up and reports the extra amount", () => {
    const result = buildTerms(BASE);
    expect("terms" in result).toBe(true);
    if (!("terms" in result)) return;
    expect(result.terms).toMatchObject({ instalments: 10, daysBetween: 7, perInstalment: 512 });
    expect(result.breakdown.totalInterest).toBeCloseTo(5_000 * 0.12 * (70 / 365));
    expect(result.breakdown.totalToRepay).toBeCloseTo(5_000 + result.breakdown.totalInterest);
    expect(result.breakdown.roundingExtra).toBeCloseTo(5_120 - result.breakdown.totalToRepay);
    expect(result.breakdown.payments).toHaveLength(10);
    expect(result.breakdown.payments[9].amount).toBe(512);
    expect(result.breakdown.payments[9].dueDate).toBe(BASE.firstDueDate + 63);
  });

  it("handles zero-interest, once-off loans with the single payment at the end", () => {
    const result = buildTerms({ ...BASE, ratePercent: 0, repayLength: 3, repayUnit: "months", frequency: "once" });
    expect("terms" in result).toBe(true);
    if (!("terms" in result)) return;
    expect(result.terms).toMatchObject({ instalments: 1, perInstalment: 5_000, daysBetween: 90 });
    expect(result.breakdown).toMatchObject({ totalInterest: 0, totalToRepay: 5_000, roundingExtra: 0 });
    expect(result.breakdown.payments).toEqual([{ number: 1, dueDate: BASE.firstDueDate, amount: 5_000 }]);
  });

  it("allows a once-off payment at 365 days and rejects 366 days with the agreed wording", () => {
    const atLimit = buildTerms({ ...BASE, ratePercent: 0, repayLength: 365, repayUnit: "days", frequency: "once" });
    expect("terms" in atLimit && atLimit.terms.daysBetween).toBe(365);
    const overLimit = buildTerms({ ...BASE, ratePercent: 0, repayLength: 366, repayUnit: "days", frequency: "once" });
    expect("error" in overLimit ? overLimit.error.en : "").toBe("A single payment can be at most 1 year (365 days) away. For longer, choose monthly payments.");
    expect("error" in overLimit ? overLimit.error.th : "").toBe("จ่ายครั้งเดียวได้ไม่เกิน 1 ปี (365 วัน) ถ้านานกว่านี้ ให้เลือกจ่ายทุกเดือน");
  });

  it("uses 30 days per month and converts monthly rates to yearly rates", () => {
    const monthly = buildTerms({ ...BASE, ratePercent: 1, rateUnit: "month", repayLength: 2, repayUnit: "months" });
    const yearly = buildTerms({ ...BASE, ratePercent: 12, rateUnit: "year", repayLength: 2, repayUnit: "months" });
    expect("terms" in monthly && "terms" in yearly).toBe(true);
    if (!("terms" in monthly) || !("terms" in yearly)) return;
    expect(monthly.terms.perInstalment).toBe(yearly.terms.perInstalment);
    expect(monthly.breakdown.totalInterest).toBeCloseTo(yearly.breakdown.totalInterest);
    expect(monthly.terms.daysBetween).toBe(7);
    expect(monthly.terms.instalments).toBe(8);
  });

  it("allows 120 payments and explains when there would be more", () => {
    const atLimit = buildTerms({ ...BASE, repayLength: 120, repayUnit: "days", frequency: "daily" });
    expect("terms" in atLimit && atLimit.terms.instalments).toBe(120);
    const overLimit = buildTerms({ ...BASE, repayLength: 121, repayUnit: "days", frequency: "daily" });
    expect("error" in overLimit ? overLimit.error.en : "").toBe("Too many payments. Choose weekly instead of daily.");
  });

  it("returns plain-language errors for bad values and payments above the limit", () => {
    expect("error" in buildTerms({ ...BASE, ratePercent: -1 })).toBe(true);
    expect("error" in buildTerms({ ...BASE, amount: 0 })).toBe(true);
    expect("error" in buildTerms({ ...BASE, repayLength: 0 })).toBe(true);
    expect("error" in buildTerms({ ...BASE, amount: 10_000_000, ratePercent: 1_000_000 })).toBe(true);
  });
});

describe("schedule conversions", () => {
  it("round-trips the example terms through the schedule form", () => {
    const exampleTerms = {
      lenderName: "Somchai",
      borrowerName: "Mali",
      amount: 5_000,
      instalments: 5,
      perInstalment: 1_100,
      daysBetween: 30,
      firstDueDate: BASE.firstDueDate,
      lateFee: 0,
    };
    const schedule = toScheduleInput(exampleTerms);
    const built = buildTerms(schedule);
    expect("terms" in built).toBe(true);
    if (!("terms" in built)) return;
    expect(built.terms).toEqual(exampleTerms);
    expect(interestFromTerms(built.terms).totalInterest).toBe(500);
    expect(interestFromTerms(built.terms).realYearlyRate).toBeGreaterThan(0);
  });

  it("sets the first payment after the frequency interval, or at the end for once", () => {
    const today = dayFromIsoDate("2026-12-01")!;
    expect(defaultFirstDueDate("daily", 70, today)).toBe(today + 1);
    expect(defaultFirstDueDate("weekly", 70, today)).toBe(today + 7);
    expect(defaultFirstDueDate("biweekly", 70, today)).toBe(today + 14);
    expect(defaultFirstDueDate("monthly", 70, today)).toBe(today + 30);
    expect(defaultFirstDueDate("once", 70, today)).toBe(today + 70);
    expect(() => defaultFirstDueDate("weekly", 0, today)).toThrow(RangeError);
  });
});
