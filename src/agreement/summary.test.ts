import { describe, expect, it } from "vitest";
import { agreementSummary } from "./summary";
import { dayFromIsoDate } from "./types";

const base = { lenderName: "สมชาย", borrowerName: "มาลี", amount: 5_000, instalments: 10, perInstalment: 600, daysBetween: 7, firstDueDate: dayFromIsoDate("2026-12-05")!, lateFee: 50 };

describe("agreement summary", () => {
  it("says who lent whom how much, and how it's repaid, in both languages", () => {
    expect(agreementSummary(base)).toEqual({
      th: "สมชาย ให้ มาลี ยืม ฿5,000 · มาลี คืนงวดละ ฿600 จำนวน 10 งวด ตั้งแต่ 5 ธ.ค. 2569 ถึง 6 ก.พ. 2570 · รวม ฿6,000",
      en: "สมชาย lent มาลี ฿5,000. มาลี repays ฿600 10 times, 5 Dec 2026 to 6 Feb 2027. Total ฿6,000.",
    });
  });

  it("describes a single repayment", () => {
    expect(agreementSummary({ ...base, instalments: 1, perInstalment: 5_250 }).en).toBe("สมชาย lent มาลี ฿5,000. มาลี repays ฿5,250 once, on 5 Dec 2026.");
  });
});
