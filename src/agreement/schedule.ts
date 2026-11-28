/**
 * Loan-rate helpers that turn a simple flat-rate quote into signed instalments.
 * The signed record format stays unchanged.
 */
import { LIMITS, normaliseName, totalRepaid, utf8Length } from "./types";
import type { Bilingual, TermsInput } from "./types";
import { yearlyInterestRate } from "./red-flags";

export type RateUnit = "month" | "year";
export type RepayUnit = "days" | "weeks" | "months";
export type Frequency = "daily" | "weekly" | "biweekly" | "monthly" | "once";
export interface ScheduleInput {
  lenderName: string;
  borrowerName: string;
  amount: number;
  ratePercent: number;
  rateUnit: RateUnit;
  repayLength: number;
  repayUnit: RepayUnit;
  frequency: Frequency;
  firstDueDate: number;
  lateFee: number;
}
export type ScheduleField = keyof ScheduleInput;
export interface Breakdown {
  totalInterest: number;
  totalToRepay: number;
  roundingExtra: number;
  firstDueDate: number;
  lastDueDate: number;
  payments: Array<{ number: number; dueDate: number; amount: number }>;
}

const UNIT_DAYS: Record<RepayUnit, number> = { days: 1, weeks: 7, months: 30 };
const FREQUENCY_DAYS: Record<Exclude<Frequency, "once">, number> = {
  daily: 1,
  weekly: 7,
  biweekly: 14,
  monthly: 30,
};
const ROUNDING_EPSILON = 1e-10;

function error(en: string, th: string): { error: Bilingual } {
  return { error: { en, th } };
}

function isFrequency(value: string): value is Frequency {
  return value === "daily" || value === "weekly" || value === "biweekly" || value === "monthly" || value === "once";
}

function paymentFrequencyDays(frequency: Frequency, repaymentDays: number): number {
  if (frequency === "once") return repaymentDays;
  return FREQUENCY_DAYS[frequency];
}

function dateInRange(day: number): boolean {
  return Number.isInteger(day) && day >= LIMITS.firstDueDate.min && day <= LIMITS.firstDueDate.max;
}

function validName(name: string): string | null {
  if (typeof name !== "string") return null;
  const clean = normaliseName(name);
  if (!clean || /[\u0000-\u001f\u007f-\u009f]/.test(clean)) return null;
  if (utf8Length(clean) < LIMITS.nameBytes.min || utf8Length(clean) > LIMITS.nameBytes.max) return null;
  return clean;
}

/** Turns form values into the TermsInput that gets signed, or a plain-words error. */
export function buildTerms(input: ScheduleInput): { terms: TermsInput; breakdown: Breakdown } | { error: Bilingual } {
  const lenderName = validName(input.lenderName);
  const borrowerName = validName(input.borrowerName);
  if (!lenderName || !borrowerName) return error("Enter both names and keep them short so they fit on both phones.", "กรุณากรอกชื่อทั้งสองคนให้สั้นเพื่อให้แสดงได้บนโทรศัพท์ทั้งสองเครื่อง");
  if (!Number.isInteger(input.amount) || input.amount < LIMITS.amount.min || input.amount > LIMITS.amount.max) {
    return error("Enter an amount from ฿1 to ฿10,000,000.", "กรุณากรอกจำนวนเงินตั้งแต่ ฿1 ถึง ฿10,000,000");
  }
  if (!Number.isFinite(input.ratePercent) || input.ratePercent < 0) {
    return error("Enter a rate of 0% or more.", "กรุณากรอกอัตราดอกเบี้ยตั้งแต่ 0% ขึ้นไป");
  }
  if (input.rateUnit !== "month" && input.rateUnit !== "year") {
    return error("Choose a rate per month or per year.", "กรุณาเลือกอัตราต่อเดือนหรือต่อปี");
  }
  if (!Number.isInteger(input.repayLength) || input.repayLength < 1) {
    return error("Enter a repayment length of at least 1.", "กรุณากรอกระยะเวลาชำระคืนอย่างน้อย 1");
  }
  if (input.repayUnit !== "days" && input.repayUnit !== "weeks" && input.repayUnit !== "months") {
    return error("Choose days, weeks or months.", "กรุณาเลือกวัน สัปดาห์ หรือเดือน");
  }
  if (!isFrequency(input.frequency)) return error("Choose how often to pay.", "กรุณาเลือกความถี่ในการชำระ");
  if (!dateInRange(input.firstDueDate)) return error("Choose a valid first payment date.", "กรุณาเลือกวันครบกำหนดงวดแรกที่ถูกต้อง");
  if (!Number.isInteger(input.lateFee) || input.lateFee < LIMITS.lateFee.min || input.lateFee > LIMITS.lateFee.max) {
    return error("Enter a late fee from ฿0 to ฿65,535.", "กรุณากรอกค่าปรับตั้งแต่ ฿0 ถึง ฿65,535");
  }

  const repaymentDays = input.repayLength * UNIT_DAYS[input.repayUnit];
  if (!Number.isSafeInteger(repaymentDays) || repaymentDays < 1) {
    return error("Choose a shorter repayment length.", "กรุณาเลือกระยะเวลาชำระคืนให้สั้นลง");
  }
  const daysBetween = paymentFrequencyDays(input.frequency, repaymentDays);
  if (daysBetween > LIMITS.daysBetween.max) {
    return error(
      "A single payment can be at most 1 year (365 days) away. For longer, choose monthly payments.",
      "จ่ายครั้งเดียวได้ไม่เกิน 1 ปี (365 วัน) ถ้านานกว่านี้ ให้เลือกจ่ายทุกเดือน",
    );
  }
  const instalments = input.frequency === "once"
    ? 1
    : Math.max(1, Math.floor(repaymentDays / daysBetween));
  if (instalments > LIMITS.instalments.max) {
    return error("Too many payments. Choose weekly instead of daily.", "จำนวนงวดมากเกินไป กรุณาเลือกชำระรายสัปดาห์แทนรายวัน");
  }

  const yearlyRate = input.ratePercent * (input.rateUnit === "month" ? 12 : 1) / 100;
  const totalInterest = input.amount * yearlyRate * (repaymentDays / 365);
  const totalToRepay = input.amount + totalInterest;
  if (!Number.isFinite(yearlyRate) || !Number.isFinite(totalInterest) || !Number.isFinite(totalToRepay)) {
    return error("That rate or repayment length is too large. Enter a smaller value.", "อัตราดอกเบี้ยหรือระยะเวลาสูงเกินไป กรุณากรอกค่าให้น้อยลง");
  }
  const perInstalment = Math.ceil(totalToRepay / instalments - ROUNDING_EPSILON);
  if (!Number.isSafeInteger(perInstalment) || perInstalment < LIMITS.perInstalment.min || perInstalment > LIMITS.perInstalment.max) {
    return error("Each payment must be no more than ฿10,000,000. Choose a lower rate or shorter term.", "แต่ละงวดต้องไม่เกิน ฿10,000,000 กรุณาลดอัตราดอกเบี้ยหรือระยะเวลา");
  }

  const lastDueDate = input.firstDueDate + (instalments - 1) * daysBetween;
  if (!Number.isSafeInteger(lastDueDate)) return error("Choose an earlier first payment date.", "กรุณาเลือกวันครบกำหนดงวดแรกให้เร็วขึ้น");
  const terms: TermsInput = {
    lenderName,
    borrowerName,
    amount: input.amount,
    instalments,
    perInstalment,
    daysBetween,
    firstDueDate: input.firstDueDate,
    lateFee: input.lateFee,
  };
  const roundingExtra = Math.max(0, perInstalment * instalments - totalToRepay);
  return {
    terms,
    breakdown: {
      totalInterest,
      totalToRepay,
      roundingExtra,
      firstDueDate: input.firstDueDate,
      lastDueDate,
      payments: Array.from({ length: instalments }, (_, index) => ({
        number: index + 1,
        dueDate: input.firstDueDate + index * daysBetween,
        amount: perInstalment,
      })),
    },
  };
}

function closestFrequency(daysBetween: number): Exclude<Frequency, "once"> {
  return (Object.entries(FREQUENCY_DAYS) as Array<[Exclude<Frequency, "once">, number]>)
    .reduce((closest, candidate) => Math.abs(candidate[1] - daysBetween) < Math.abs(closest[1] - daysBetween) ? candidate : closest)[0];
}

/** Reverse: a TermsInput (example, AI, an old record) back to form values. */
export function toScheduleInput(terms: TermsInput): ScheduleInput {
  const once = terms.instalments === 1;
  const frequency: Frequency = once ? "once" : closestFrequency(terms.daysBetween);
  const stepDays = frequency === "once" ? terms.daysBetween : FREQUENCY_DAYS[frequency];
  const repaymentDays = Math.max(stepDays, terms.instalments * stepDays);
  let repayUnit: RepayUnit = "days";
  let repayLength = repaymentDays;
  if (repaymentDays % 30 === 0) {
    repayUnit = "months";
    repayLength = repaymentDays / 30;
  } else if (repaymentDays % 7 === 0) {
    repayUnit = "weeks";
    repayLength = repaymentDays / 7;
  }
  const totalInterest = Math.max(0, totalRepaid(terms) - terms.amount);
  const ratePercent = totalInterest === 0 || terms.amount <= 0
    ? 0
    : (totalInterest / terms.amount) * (365 / repaymentDays) * 100;
  return {
    lenderName: terms.lenderName,
    borrowerName: terms.borrowerName,
    amount: terms.amount,
    ratePercent,
    rateUnit: "year",
    repayLength,
    repayUnit,
    frequency,
    firstDueDate: terms.firstDueDate,
    lateFee: terms.lateFee,
  };
}

/** Interest in baht and the real yearly cost, computed only from the signed numbers. */
export function interestFromTerms(terms: TermsInput): { totalInterest: number; realYearlyRate: number } {
  const totalInterest = Math.max(0, totalRepaid(terms) - terms.amount);
  return { totalInterest, realYearlyRate: yearlyInterestRate(terms) };
}

export function defaultFirstDueDate(frequency: Frequency, repayDays: number, today: number): number {
  if (!isFrequency(frequency)) throw new RangeError("Frequency must be daily, weekly, biweekly, monthly or once.");
  if (!Number.isSafeInteger(repayDays) || repayDays < 1) throw new RangeError("Repayment days must be a positive whole number.");
  if (!Number.isSafeInteger(today)) throw new RangeError("Today must be a whole calendar day.");
  const dueDate = today + paymentFrequencyDays(frequency, repayDays);
  if (!Number.isSafeInteger(dueDate)) throw new RangeError("First payment date is outside the supported range.");
  return dueDate;
}
