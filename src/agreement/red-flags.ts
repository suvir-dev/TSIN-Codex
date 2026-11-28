/**
 * Yearly interest rate and warnings about unfair terms.
 * Owner: dev-1 (D2). The formula is defined in the design issue.
 */
import { dayFromUnixSeconds, LIMITS, totalRepaid } from "./types";
import type { RedFlag, TermsInput } from "./types";

/** Thailand's cap for loans between individuals: 15% a year (Civil and Commercial Code s.654). */
export const LEGAL_YEARLY_RATE_CAP = 0.15;

const SECONDS_UINT32_MAX = 0xffff_ffff;
const BISECTION_STEPS = 200;
const MAX_BRACKET_DOUBLINGS = 60;

function assertIntegerRange(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}.`);
  }
}

function assertRateTerms(terms: TermsInput): void {
  assertIntegerRange("amount", terms.amount, LIMITS.amount.min, LIMITS.amount.max);
  assertIntegerRange("instalments", terms.instalments, LIMITS.instalments.min, LIMITS.instalments.max);
  assertIntegerRange("perInstalment", terms.perInstalment, LIMITS.perInstalment.min, LIMITS.perInstalment.max);
  assertIntegerRange("daysBetween", terms.daysBetween, LIMITS.daysBetween.min, LIMITS.daysBetween.max);
}

/** Present value of the scheduled instalments minus the amount lent. */
function annuityDifference(rate: number, terms: TermsInput): number {
  // log1p/expm1 retain precision when the periodic rate is close to zero.
  const discountedPayments = -Math.expm1(-terms.instalments * Math.log1p(rate));
  return (terms.perInstalment * discountedPayments) / rate - terms.amount;
}

/**
 * Simple annual rate as a fraction; 0 when total repaid is no greater than the
 * amount lent. For a positive rate, solves the fixed-period annuity equation
 * with a deterministic bracket and exactly 200 bisection steps.
 */
export function yearlyInterestRate(terms: TermsInput): number {
  assertRateTerms(terms);
  if (totalRepaid(terms) <= terms.amount) return 0;

  let low = 0;
  let high = 1;
  let doublings = 0;
  while (annuityDifference(high, terms) > 0 && doublings < MAX_BRACKET_DOUBLINGS) {
    high *= 2;
    doublings += 1;
  }
  if (annuityDifference(high, terms) > 0) {
    throw new RangeError("Could not bracket the instalment rate.");
  }

  for (let step = 0; step < BISECTION_STEPS; step += 1) {
    const middle = (low + high) / 2;
    if (annuityDifference(middle, terms) > 0) low = middle;
    else high = middle;
  }

  const instalmentRate = (low + high) / 2;
  return (instalmentRate * 365) / terms.daysBetween;
}

/** "36.5%": the rate rounded to one decimal, the same on every device. */
export function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate < 0 || !Number.isFinite(rate * 1000)) {
    throw new RangeError("Rate must be a finite, non-negative number.");
  }
  const percent = Math.round(rate * 1000) / 10;
  return `${(percent === 0 ? 0 : percent).toFixed(1)}%`;
}

function formatBaht(amount: number): string {
  return `฿${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

function redFlag(id: RedFlag["id"], th: string, en: string): RedFlag {
  return { id, th, en };
}

/**
 * Warnings in Thai and English: above the 15% cap, total repaid at least 1.5x
 * the amount, first payment within 7 days of createdAt's UTC day, late fee over
 * 10% of an instalment.
 */
export function findRedFlags(terms: TermsInput, createdAt: number): RedFlag[] {
  assertRateTerms(terms);
  assertIntegerRange("firstDueDate", terms.firstDueDate, LIMITS.firstDueDate.min, LIMITS.firstDueDate.max);
  assertIntegerRange("lateFee", terms.lateFee, LIMITS.lateFee.min, LIMITS.lateFee.max);
  assertIntegerRange("createdAt", createdAt, 1, SECONDS_UINT32_MAX);

  const flags: RedFlag[] = [];
  const rate = yearlyInterestRate(terms);
  const rateText = formatRate(rate);
  const total = totalRepaid(terms);

  // Ignore only the last few floating-point bits so an exact 15% loan stays
  // unflagged despite the fixed bisection approximation.
  const rateTolerance = 8 * Number.EPSILON * Math.max(1, Math.abs(rate));
  if (rate > LEGAL_YEARLY_RATE_CAP + rateTolerance) {
    flags.push(redFlag(
      "interest-above-cap",
      `อัตราดอกเบี้ยต่อปี ${rateText} สูงกว่าเพดานตามกฎหมาย 15% ต่อปีสำหรับการกู้ยืมระหว่างบุคคล (ประมวลกฎหมายแพ่งและพาณิชย์ มาตรา 654)`,
      `Yearly interest ${rateText} is above the 15% legal cap for loans between individuals (Civil and Commercial Code s.654).`,
    ));
  }

  if (total >= 1.5 * terms.amount) {
    flags.push(redFlag(
      "total-repaid-high",
      `ยอดชำระรวม ${formatBaht(total)} มากกว่าหรือเท่ากับ 1.5 เท่าของเงินต้น ${formatBaht(terms.amount)}`,
      `Total repayment ${formatBaht(total)} is at least 1.5 times the principal ${formatBaht(terms.amount)}.`,
    ));
  }

  const daysUntilFirstPayment = terms.firstDueDate - dayFromUnixSeconds(createdAt);
  if (daysUntilFirstPayment <= 7) {
    flags.push(redFlag(
      "first-payment-soon",
      `กำหนดชำระงวดแรกห่างจากวันทำสัญญา ${daysUntilFirstPayment} วัน (ไม่เกิน 7 วัน)`,
      `The first payment is due ${daysUntilFirstPayment} days from the agreement date (within 7 days).`,
    ));
  }

  if (terms.lateFee > 0.1 * terms.perInstalment) {
    flags.push(redFlag(
      "late-fee-high",
      `ค่าปรับล่าช้า ${formatBaht(terms.lateFee)} สูงกว่า 10% ของค่างวด ${formatBaht(terms.perInstalment)}`,
      `Late fee ${formatBaht(terms.lateFee)} exceeds 10% of one instalment (${formatBaht(terms.perInstalment)}).`,
    ));
  }

  return flags;
}
