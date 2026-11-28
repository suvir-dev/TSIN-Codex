import { describe, expect, it } from "vitest";
import { agreementFacts, agreementPdfName, writeImagePdf } from "./agreement-pdf";
import { exportRecord, generateKeyPair, signTerms } from "./crypto";
import { findRecordText } from "./export";
import { decodeTerms, encodeTerms } from "./record";
import { dayFromIsoDate } from "./types";
import type { SignedAgreement } from "./types";

function agreement(): SignedAgreement {
  const borrower = generateKeyPair();
  const lender = generateKeyPair();
  const termsBytes = encodeTerms({
    agreementId: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
    createdAt: Date.UTC(2026, 10, 28, 8, 4) / 1000, // 15:04 in Thailand
    amount: 5_000, instalments: 10, perInstalment: 600, daysBetween: 7,
    firstDueDate: dayFromIsoDate("2026-12-05")!, lateFee: 50,
    lenderName: "สมชาย", borrowerName: "มาลี / Malee",
  });
  return {
    terms: decodeTerms(termsBytes), termsBytes,
    borrowerKey: borrower.publicKey, borrowerSignature: signTerms("borrower", termsBytes, borrower).signature,
    lenderKey: lender.publicKey, lenderSignature: signTerms("lender", termsBytes, lender, borrower.publicKey).signature,
  };
}

describe("agreement PDF", () => {
  it("writes a well-formed PDF with one image per page and the record inside", () => {
    const signed = agreement();
    const record = exportRecord(signed);
    const fakeJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    const pdf = writeImagePdf([{ jpeg: fakeJpeg, width: 1240, height: 1754 }, { jpeg: fakeJpeg, width: 1240, height: 1754 }], { title: "สัญญากู้ยืมเงิน", record });
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/Count 2");
    expect(text.match(/\/Subtype \/Image/g)).toHaveLength(2);
    // Every cross-reference offset points at its object.
    const xrefAt = Number(text.match(/startxref\n(\d+)/)![1]);
    const entries = text.slice(xrefAt).split("\n").slice(3).filter((line) => / 00000 n $/.test(line));
    entries.forEach((line, i) => expect(text.slice(Number(line.slice(0, 10)), Number(line.slice(0, 10)) + 12)).toMatch(new RegExp(`^${i + 1} 0 obj`)));
    // Check a record finds the signed record in the PDF file's text.
    expect(findRecordText(new TextDecoder().decode(pdf))).toBe(record);
  });

  it("lists the key facts in plain words, in the chosen language", () => {
    const signed = agreement();
    const th = Object.fromEntries(agreementFacts(signed, "th"));
    expect(th["ผู้ให้กู้"]).toBe("สมชาย");
    expect(th["จำนวนเงินที่ยืม"]).toBe("฿5,000");
    expect(th["ยอดที่ต้องคืนทั้งหมด"]).toBe("฿6,000");
    expect(th["การผ่อนชำระ"]).toBe("10 งวด งวดละ ฿600 ทุก 7 วัน");
    expect(th["วันที่ทำสัญญา"]).toBe("28 พ.ย. 2569 เวลา 15:04 น.");
    const en = Object.fromEntries(agreementFacts(signed, "en"));
    expect(en["Late fee"]).toBe("฿50 per late payment");
    expect(en["Agreed on"]).toBe("28 Nov 2026, 15:04 Thailand time");
    expect(en["Real yearly cost"]).toMatch(/^about \d+\.\d% a year$/);
    expect(en["Match code"]).toMatch(/^\d{3} \d{3}$/);
  });

  it("names the file by date and borrower, safely", () => {
    expect(agreementPdfName(agreement())).toBe("chirp-agreement-2026-11-28-มาลี-Malee.pdf");
  });
});
