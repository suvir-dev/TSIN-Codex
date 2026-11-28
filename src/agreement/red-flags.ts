/**
 * Yearly interest rate and warnings about unfair terms.
 * Owner: dev-1 (D2). The formula is defined in the design issue.
 */
import { notImplemented } from "./not-implemented";
import type { RedFlag, TermsInput } from "./types";

/** Thailand's cap for loans between individuals: 15% a year (Civil and Commercial Code s.654). */
export const LEGAL_YEARLY_RATE_CAP = 0.15;

/** Simple yearly rate as a fraction (0.365 = 36.5%); 0 when total repaid <= amount. */
export function yearlyInterestRate(terms: TermsInput): number {
  throw notImplemented("yearlyInterestRate", terms);
}

/** "36.5%": the rate rounded to one decimal, the same on every device. */
export function formatRate(rate: number): string {
  throw notImplemented("formatRate", rate);
}

/**
 * Warnings in Thai and English: above the 15% cap, total repaid at least 1.5x
 * the amount, first payment within 7 days of createdAt's UTC day, late fee over
 * 10% of an instalment.
 */
export function findRedFlags(terms: TermsInput, createdAt: number): RedFlag[] {
  throw notImplemented("findRedFlags", terms, createdAt);
}
