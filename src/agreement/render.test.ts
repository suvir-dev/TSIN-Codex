import { describe, expect, it } from "vitest";
import { dayFromIsoDate, type Terms } from "./types";
import { formatBaht, formatDate, renderAgreement } from "./render";

const CREATED_AT = dayFromIsoDate("2026-11-30")! * 86_400 + 86_399;

function makeTerms(overrides: Partial<Terms> = {}): Terms {
  return {
    lenderName: "Somchai",
    borrowerName: "Mali",
    amount: 5_400,
    instalments: 3,
    perInstalment: 1_800,
    daysBetween: 30,
    firstDueDate: dayFromIsoDate("2026-12-05")!,
    lateFee: 0,
    agreementId: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]),
    createdAt: CREATED_AT,
    ...overrides,
  };
}

describe("formatBaht", () => {
  it("groups whole baht in threes without locale APIs", () => {
    expect(formatBaht(0)).toBe("฿0");
    expect(formatBaht(5_000)).toBe("฿5,000");
    expect(formatBaht(10_000_000)).toBe("฿10,000,000");
    expect(formatBaht(1_200_000_000)).toBe("฿1,200,000,000");
  });

  it("rejects negative, fractional, and non-finite amounts", () => {
    for (const amount of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => formatBaht(amount)).toThrow(RangeError);
    }
  });
});

describe("formatDate", () => {
  it("uses fixed English and Thai month names and UTC days", () => {
    const leapDay = dayFromIsoDate("2024-02-29")!;
    expect(formatDate(leapDay, "en")).toBe("29 Feb 2024");
    expect(formatDate(leapDay, "th")).toBe("29 ก.พ. 2567");
    expect(formatDate(dayFromIsoDate("2026-12-31")!, "en")).toBe("31 Dec 2026");
    expect(formatDate(dayFromIsoDate("2027-01-01")!, "th")).toBe("1 ม.ค. 2570");
    expect(formatDate(0, "en")).toBe("1 Jan 1970");
  });

  it("rejects invalid days and language codes", () => {
    for (const day of [1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER]) {
      expect(() => formatDate(day, "en")).toThrow(RangeError);
    }
    expect(() => formatDate(0, "fr" as "en")).toThrow(RangeError);
  });
});

describe("renderAgreement", () => {
  it("renders the complete agreement in stable English and Thai text", () => {
    expect(renderAgreement(makeTerms(), "482 913")).toEqual({
      en: [
        "Loan agreement",
        "Agreement ID: 0001020304050607",
        "Created: 30 Nov 2026",
        "Lender: Somchai",
        "Borrower: Mali",
        "Amount lent: ฿5,400",
        "Repayment schedule:",
        "1. 5 Dec 2026 — ฿1,800",
        "2. 4 Jan 2027 — ฿1,800",
        "3. 3 Feb 2027 — ฿1,800",
        "Total repaid: ฿5,400",
        "Total interest: ฿0",
        "Real yearly cost: about 0.0% a year",
        "Late fee: None",
        "Match code: 482 913",
      ].join("\n"),
      th: [
        "สัญญากู้ยืม",
        "รหัสข้อตกลง: 0001020304050607",
        "สร้างเมื่อ: 30 พ.ย. 2569",
        "ผู้ให้กู้: Somchai",
        "ผู้กู้: Mali",
        "จำนวนเงินกู้: ฿5,400",
        "กำหนดชำระ:",
        "1. 5 ธ.ค. 2569 — ฿1,800",
        "2. 4 ม.ค. 2570 — ฿1,800",
        "3. 3 ก.พ. 2570 — ฿1,800",
        "ยอดชำระรวม: ฿5,400",
        "ดอกเบี้ยรวม: ฿0",
        "ต้นทุนต่อปีจริง: ประมาณ 0.0% ต่อปี",
        "ค่าปรับล่าช้า: ไม่มี",
        "รหัสตรวจสอบ: 482 913",
      ].join("\n"),
    });
  });

  it("lists every date in a 120-instalment schedule and preserves Thai names", () => {
    const terms = makeTerms({
      lenderName: "สมชาย",
      borrowerName: "มะลิ",
      amount: 120_000,
      instalments: 120,
      perInstalment: 1_000,
      daysBetween: 30,
      firstDueDate: dayFromIsoDate("2024-02-29")!,
      lateFee: 250,
    });
    const rendered = renderAgreement(terms, "000 042");
    const schedule = rendered.en.split("Repayment schedule:\n")[1].split("\nTotal repaid:")[0].split("\n");
    const expectedSchedule = Array.from({ length: 120 }, (_, index) => {
      const day = terms.firstDueDate + index * terms.daysBetween;
      return `${index + 1}. ${formatDate(day, "en")} — ฿1,000`;
    });

    expect(schedule).toHaveLength(120);
    expect(schedule).toEqual(expectedSchedule);
    expect(rendered.th).toContain("ผู้ให้กู้: สมชาย");
    expect(rendered.th).toContain("ผู้กู้: มะลิ");
    expect(rendered.en).toContain("Late fee: ฿250 per late instalment");
    expect(rendered.th).toContain("ค่าปรับล่าช้า: ฿250 ต่องวดที่ชำระล่าช้า");
  });

  it("shows interest from signed totals and the annual cost calculated from the repayment schedule", () => {
    const terms = makeTerms({ amount: 5_000, instalments: 5, perInstalment: 1_100, daysBetween: 30 });
    const rendered = renderAgreement(terms, "482 913");
    expect(rendered.en).toContain("Total interest: ฿500");
    expect(rendered.en).toMatch(/Real yearly cost: about [0-9.]+% a year/);
    expect(rendered.th).toContain("ดอกเบี้ยรวม: ฿500");
    expect(rendered.th).toMatch(/ต้นทุนต่อปีจริง: ประมาณ [0-9.]+% ต่อปี/);
  });

  it("rejects malformed terms and match codes", () => {
    expect(() => renderAgreement(makeTerms({ agreementId: new Uint8Array(7) }), "482 913")).toThrow(RangeError);
    expect(() => renderAgreement(makeTerms({ lenderName: "  Somchai" }), "482 913")).toThrow(RangeError);
    expect(() => renderAgreement(makeTerms(), "482913")).toThrow(RangeError);
  });
});
