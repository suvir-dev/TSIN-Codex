/**
 * The agreement as plain text in Thai and English, from a fixed template.
 * Owner: dev-1 (D1).
 *
 * Output must be byte-identical on every device: no Intl or toLocaleString,
 * fixed month-name tables, Thai dates in the Buddhist year (+543), baht as "฿5,000".
 */
import { formatRate } from "./red-flags";
import { interestFromTerms } from "./schedule";
import { dayFromUnixSeconds, dueDays, LIMITS, normaliseName, toHex, totalRepaid, utf8Length } from "./types";
import type { Lang, RenderedAgreement, Terms } from "./types";

const DAY_MS = 86_400_000;
const SECONDS_UINT32_MAX = 0xffff_ffff;

const ENGLISH_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

function assertIntegerRange(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}.`);
  }
}

function assertName(name: string, field: string): void {
  if (
    typeof name !== "string"
    || name.length === 0
    || normaliseName(name) !== name
    || utf8Length(name) < LIMITS.nameBytes.min
    || utf8Length(name) > LIMITS.nameBytes.max
    || /[\u0000-\u001f\u007f-\u009f]/.test(name)
  ) {
    throw new RangeError(`${field} must be a trimmed, NFC-normalised name of 1 to 30 UTF-8 bytes without control characters.`);
  }
}

function assertTerms(terms: Terms): void {
  if (terms === null || typeof terms !== "object") throw new TypeError("Terms are required.");
  assertName(terms.lenderName, "lenderName");
  assertName(terms.borrowerName, "borrowerName");
  assertIntegerRange("amount", terms.amount, LIMITS.amount.min, LIMITS.amount.max);
  assertIntegerRange("instalments", terms.instalments, LIMITS.instalments.min, LIMITS.instalments.max);
  assertIntegerRange("perInstalment", terms.perInstalment, LIMITS.perInstalment.min, LIMITS.perInstalment.max);
  assertIntegerRange("daysBetween", terms.daysBetween, LIMITS.daysBetween.min, LIMITS.daysBetween.max);
  assertIntegerRange("firstDueDate", terms.firstDueDate, LIMITS.firstDueDate.min, LIMITS.firstDueDate.max);
  assertIntegerRange("lateFee", terms.lateFee, LIMITS.lateFee.min, LIMITS.lateFee.max);
  assertIntegerRange("createdAt", terms.createdAt, 1, SECONDS_UINT32_MAX);
  if (!(terms.agreementId instanceof Uint8Array) || terms.agreementId.length !== 8) {
    throw new RangeError("agreementId must contain exactly 8 bytes.");
  }
}

/**
 * Names, amount, every due date, total repaid, total interest, real yearly cost, late fee,
 * agreement ID (hex), created date, and match code, in both languages.
 */
export function renderAgreement(terms: Terms, matchCode: string): RenderedAgreement {
  assertTerms(terms);
  if (typeof matchCode !== "string" || !/^[0-9]{3} [0-9]{3}$/.test(matchCode)) {
    throw new RangeError("matchCode must contain six digits grouped as 3 3.");
  }

  const id = toHex(terms.agreementId);
  const createdDay = dayFromUnixSeconds(terms.createdAt);
  const total = formatBaht(totalRepaid(terms));
  const amount = formatBaht(terms.amount);
  const instalment = formatBaht(terms.perInstalment);
  const interest = interestFromTerms(terms);
  const interestAmount = formatBaht(interest.totalInterest);
  const rate = formatRate(interest.realYearlyRate);
  const lateFee = terms.lateFee === 0 ? null : formatBaht(terms.lateFee);
  const schedule = dueDays(terms);

  const scheduleEn = schedule
    .map((day, index) => `${index + 1}. ${formatDate(day, "en")} — ${instalment}`)
    .join("\n");
  const scheduleTh = schedule
    .map((day, index) => `${index + 1}. ${formatDate(day, "th")} — ${instalment}`)
    .join("\n");

  return {
    en: [
      "Loan agreement",
      `Agreement ID: ${id}`,
      `Created: ${formatDate(createdDay, "en")}`,
      `Lender: ${terms.lenderName}`,
      `Borrower: ${terms.borrowerName}`,
      `Amount lent: ${amount}`,
      "Repayment schedule:",
      scheduleEn,
      `Total repaid: ${total}`,
      `Total interest: ${interestAmount}`,
      `Real yearly cost: about ${rate} a year`,
      `Late fee: ${lateFee === null ? "None" : `${lateFee} per late instalment`}`,
      `Match code: ${matchCode}`,
    ].join("\n"),
    th: [
      "สัญญากู้ยืม",
      `รหัสข้อตกลง: ${id}`,
      `สร้างเมื่อ: ${formatDate(createdDay, "th")}`,
      `ผู้ให้กู้: ${terms.lenderName}`,
      `ผู้กู้: ${terms.borrowerName}`,
      `จำนวนเงินกู้: ${amount}`,
      "กำหนดชำระ:",
      scheduleTh,
      `ยอดชำระรวม: ${total}`,
      `ดอกเบี้ยรวม: ${interestAmount}`,
      `ต้นทุนต่อปีจริง: ประมาณ ${rate} ต่อปี`,
      `ค่าปรับล่าช้า: ${lateFee === null ? "ไม่มี" : `${lateFee} ต่องวดที่ชำระล่าช้า`}`,
      `รหัสตรวจสอบ: ${matchCode}`,
    ].join("\n"),
  };
}

/** "฿5,000" with deterministic three-digit grouping. */
export function formatBaht(amount: number): string {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError("Baht amount must be a non-negative safe integer.");
  }
  const digits = String(amount);
  const firstGroupLength = digits.length % 3 || 3;
  const groups = [digits.slice(0, firstGroupLength)];
  for (let index = firstGroupLength; index < digits.length; index += 3) {
    groups.push(digits.slice(index, index + 3));
  }
  return `฿${groups.join(",")}`;
}

/** A UTC day since 1970-01-01, formatted with fixed month names. */
export function formatDate(day: number, lang: Lang): string {
  if (!Number.isSafeInteger(day)) throw new RangeError("Date day must be a safe integer.");
  if (lang !== "en" && lang !== "th") throw new RangeError("Language must be en or th.");

  const date = new Date(day * DAY_MS);
  if (!Number.isFinite(date.getTime())) throw new RangeError("Date day is outside the supported range.");
  const dayOfMonth = date.getUTCDate();
  const monthIndex = date.getUTCMonth();
  const year = date.getUTCFullYear();
  if (year < 0 || year > 9999) throw new RangeError("Date year must be from 0000 to 9999.");

  if (lang === "en") return `${dayOfMonth} ${ENGLISH_MONTHS[monthIndex]} ${String(year).padStart(4, "0")}`;
  return `${dayOfMonth} ${THAI_MONTHS[monthIndex]} ${year + 543}`;
}
