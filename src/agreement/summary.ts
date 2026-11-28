/**
 * A one-sentence, plain-words summary of an agreement in Thai and English,
 * computed only from the signed numbers, so both phones show the same text.
 * Owner: lead.
 */
import { formatBaht, formatDate } from "./render";
import { dueDays, totalRepaid } from "./types";
import type { Bilingual, TermsInput } from "./types";

export function agreementSummary(terms: TermsInput): Bilingual {
  const days = dueDays(terms);
  const first = days[0];
  const last = days[days.length - 1];
  const amount = formatBaht(terms.amount);
  const each = formatBaht(terms.perInstalment);
  const total = formatBaht(totalRepaid(terms));
  const { lenderName: lender, borrowerName: borrower, instalments: n } = terms;
  if (n === 1) {
    return {
      th: `${lender} ให้ ${borrower} ยืม ${amount} · ${borrower} คืน ${each} ครั้งเดียว วันที่ ${formatDate(first, "th")}`,
      en: `${lender} lent ${borrower} ${amount}. ${borrower} repays ${each} once, on ${formatDate(first, "en")}.`,
    };
  }
  return {
    th: `${lender} ให้ ${borrower} ยืม ${amount} · ${borrower} คืนงวดละ ${each} จำนวน ${n} งวด ตั้งแต่ ${formatDate(first, "th")} ถึง ${formatDate(last, "th")} · รวม ${total}`,
    en: `${lender} lent ${borrower} ${amount}. ${borrower} repays ${each} ${n} times, ${formatDate(first, "en")} to ${formatDate(last, "en")}. Total ${total}.`,
  };
}
