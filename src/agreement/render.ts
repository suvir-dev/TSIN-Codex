/**
 * The agreement as plain text in Thai and English, from a fixed template.
 * Owner: dev-1 (D1).
 *
 * Output must be byte-identical on every device: no Intl or toLocaleString,
 * fixed month-name tables, Thai dates in the Buddhist year (+543), baht as "฿5,000".
 */
import { notImplemented } from "./not-implemented";
import type { Lang, RenderedAgreement, Terms } from "./types";

/**
 * Names, amount, every due date, total repaid, yearly interest rate, late fee,
 * agreement ID (hex), created date, and match code, in both languages.
 */
export function renderAgreement(terms: Terms, matchCode: string): RenderedAgreement {
  throw notImplemented("renderAgreement", terms, matchCode);
}

/** "฿5,000" */
export function formatBaht(amount: number): string {
  throw notImplemented("formatBaht", amount);
}

/** A date (days since 1970-01-01, UTC) in the given language, e.g. "5 Dec 2026" or "5 ธ.ค. 2569". */
export function formatDate(day: number, lang: Lang): string {
  throw notImplemented("formatDate", day, lang);
}
