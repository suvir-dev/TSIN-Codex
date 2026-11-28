// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeTerms } from "./record";
import { exportRecord, generateKeyPair, signTerms } from "./crypto";
import { downloadAgreementPdf } from "./agreement-pdf";
import { dayFromIsoDate } from "./types";
import type { SignedAgreement, Terms } from "./types";
import { findRecordText, mountRecordChecker, mountRecordExport, recordFile } from "./export";
import { setLang } from "./lang";

vi.mock("./agreement-pdf", () => ({ downloadAgreementPdf: vi.fn() }));

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");

function makeAgreement(overrides: Partial<Terms> = {}): SignedAgreement {
  const terms: Terms = {
    agreementId: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
    createdAt: 1_798_000_000,
    lenderName: "Somchai",
    borrowerName: "มะลิ",
    amount: 5_000,
    instalments: 5,
    perInstalment: 1_100,
    daysBetween: 30,
    firstDueDate: dayFromIsoDate("2026-12-15")!,
    lateFee: 25,
    ...overrides,
  };
  const termsBytes = encodeTerms(terms);
  const borrower = generateKeyPair();
  const lender = generateKeyPair();
  return {
    terms,
    termsBytes,
    borrowerKey: borrower.publicKey,
    borrowerSignature: signTerms("borrower", termsBytes, borrower).signature,
    lenderKey: lender.publicKey,
    lenderSignature: signTerms("lender", termsBytes, lender, borrower.publicKey).signature,
  };
}

function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  return { container, clean: () => container.remove() };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(downloadAgreementPdf).mockReset();
  setLang("th");
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  else Reflect.deleteProperty(URL, "createObjectURL");
});

describe("recordFile and findRecordText", () => {
  it("exports the readable version 2 fields in plain-language order", () => {
    const agreement = makeAgreement();
    const file = recordFile(agreement);
    const json = JSON.parse(file.json);
    const record = exportRecord(agreement);
    expect(file.name).toMatch(/^chirp-agreement-\d{4}-\d{2}-\d{2}-มะลิ\.json$/);
    expect(Object.keys(json)).toEqual([
      "document", "status", "summary", "lender", "borrower", "amountLent", "totalInterest", "totalToRepay",
      "realYearlyCost", "lateFee", "payments", "matchCode", "signedAt", "howToCheck", "fileVersion", "record",
    ]);
    expect(json).toMatchObject({
      document: "สัญญากู้ยืมเงิน Chirp / Chirp loan agreement",
      status: "ลงนามแล้วทั้งสองฝ่าย / Signed by both people",
      lender: "Somchai",
      borrower: "มะลิ",
      amountLent: "฿5,000",
      totalInterest: "฿500",
      totalToRepay: "฿5,500",
      realYearlyCost: expect.stringMatching(/^about \d+\.\d% a year$/),
      lateFee: "฿25 per late payment",
      signedAt: expect.stringMatching(/^\d{1,2} [A-Z][a-z]{2} 2026, \d{2}:\d{2} Thailand time$/),
      fileVersion: 2,
      payments: [
        { number: 1, dueDate: "2026-12-15", dueDateThai: "15 ธ.ค. 2569", amount: "฿1,100" },
        { number: 2, dueDate: "2027-01-14", dueDateThai: "14 ม.ค. 2570", amount: "฿1,100" },
        { number: 3, dueDate: "2027-02-13", dueDateThai: "13 ก.พ. 2570", amount: "฿1,100" },
        { number: 4, dueDate: "2027-03-15", dueDateThai: "15 มี.ค. 2570", amount: "฿1,100" },
        { number: 5, dueDate: "2027-04-14", dueDateThai: "14 เม.ย. 2570", amount: "฿1,100" },
      ],
      matchCode: expect.stringMatching(/^\d{3} \d{3}$/),
      summary: { th: expect.stringContaining("Somchai"), en: expect.stringContaining("Somchai lent") },
      howToCheck: { th: expect.stringContaining("ตรวจสอบบันทึก"), en: expect.stringContaining("Check a record") },
      record,
    });
    expect(file.json).toContain("\n  \"record\"");
  });

  it("keeps Thai borrower names and strips unsafe filename characters", () => {
    const file = recordFile(makeAgreement({ borrowerName: "มะลิ/กู้:ทด" }));
    expect(file.name).toMatch(/^chirp-agreement-\d{4}-\d{2}-\d{2}-มะลิกู้ทด\.json$/);
    expect(file.name).not.toMatch(/[\\/:*?"<>|]/);
  });

  it("finds a record in pasted text and in JSON, and rejects text without one", () => {
    const record = exportRecord(makeAgreement());
    expect(findRecordText(`Please check this:\n${record}\nThanks!`)).toBe(record);
    expect(findRecordText(JSON.stringify({ record }))).toBe(record);
    expect(findRecordText("no record here")).toBeNull();
    expect(findRecordText("")).toBeNull();
  });
});

describe("record export and checker", () => {
  it("shows the selected language in export and check screens", () => {
    const thaiAgreement = makeAgreement();
    const { container, clean } = mount();
    setLang("th");
    const thaiExport = mountRecordExport(container, thaiAgreement);
    expect(container.textContent).toContain("บันทึกสัญญาที่ลงนามแล้ว");
    expect(container.textContent).not.toContain("Signed agreement record");
    thaiExport.destroy();

    const thaiChecker = mountRecordChecker(container);
    const thaiDetails = container.querySelector<HTMLDetailsElement>(".agreement-checker__paste")!;
    thaiDetails.open = true;
    container.querySelector<HTMLTextAreaElement>("textarea")!.value = exportRecord(thaiAgreement);
    container.querySelector<HTMLButtonElement>(".agreement-checker__paste button")!.click();
    expect(container.textContent).toContain("บันทึกแท้และไม่ถูกแก้ไข");
    expect(container.textContent).not.toContain("Genuine and unchanged");
    thaiChecker.destroy();

    const englishAgreement = makeAgreement({ borrowerName: "Malee" });
    setLang("en");
    const englishExport = mountRecordExport(container, englishAgreement);
    expect(container.textContent).toContain("Signed agreement record");
    expect(container.textContent).not.toContain("บันทึกสัญญาที่ลงนามแล้ว");
    englishExport.destroy();
    const englishChecker = mountRecordChecker(container);
    const englishDetails = container.querySelector<HTMLDetailsElement>(".agreement-checker__paste")!;
    englishDetails.open = true;
    container.querySelector<HTMLTextAreaElement>("textarea")!.value = exportRecord(englishAgreement);
    container.querySelector<HTMLButtonElement>(".agreement-checker__paste button")!.click();
    expect(container.textContent).toContain("Genuine and unchanged");
    expect(container.textContent?.replaceAll("฿", "")).not.toMatch(/[\u0E00-\u0E7F]/);
    englishChecker.destroy();
    clean();
  });

  it("keeps file selection primary and opens paste as the secondary option", async () => {
    setLang("en");
    const { container, clean } = mount();
    const checker = mountRecordChecker(container);
    const fileInput = container.querySelector<HTMLInputElement>("input[type=file]")!;
    expect(fileInput.className).toContain("agreement-checker__file");
    expect(container.querySelector<HTMLButtonElement>(".agreement-checker__choose")?.textContent).toContain("Choose a file");
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.hidden).toBe(true);
    container.querySelector(".agreement-checker__paste summary")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(container.querySelector<HTMLTextAreaElement>("textarea")?.hidden).toBe(false));
    expect(container.querySelector<HTMLButtonElement>(".agreement-checker__paste button")?.hidden).toBe(false);
    checker.destroy();
    clean();
  });

  it("renders a QR code and supports copy and PDF download", async () => {
    setLang("en");
    const { container, clean } = mount();
    vi.mocked(downloadAgreementPdf).mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    });
    const agreement = makeAgreement();
    const view = mountRecordExport(container, agreement);
    await vi.waitFor(() => expect(container.querySelector("img.agreement-export__image")).not.toBeNull());

    const buttons = [...container.querySelectorAll("button")];
    buttons.find((button) => button.textContent?.includes("Download record"))?.click();
    buttons.find((button) => button.textContent?.includes("Copy record"))?.click();
    await vi.waitFor(() => expect(container.textContent).toContain("Record copied."));
    expect(downloadAgreementPdf).toHaveBeenCalledExactlyOnceWith(agreement);
    view.destroy();
    clean();
  });

  it("shows a verified agreement and bilingual reason when its signature is tampered", () => {
    setLang("en");
    const agreement = makeAgreement();
    const { container, clean } = mount();
    const checker = mountRecordChecker(container);
    const textarea = container.querySelector("textarea")!;
    const pasteDetails = container.querySelector<HTMLDetailsElement>(".agreement-checker__paste")!;
    pasteDetails.open = true;
    textarea.hidden = false;
    const check = container.querySelector<HTMLButtonElement>(".agreement-checker__paste button")!;
    textarea.value = exportRecord(agreement);
    check.click();
    expect(container.querySelector(".agreement-checker__card--success")?.textContent).toContain("Genuine and unchanged, signed by Somchai and มะลิ");
    expect(container.querySelector(".agreement-checker__summary")?.textContent).toContain("Somchai lent");
    expect(container.querySelector(".agreement-checker__identity-note")?.textContent).toContain("does not prove who the people really are");
    expect(container.querySelector(".agreement-checker__full-terms")?.textContent).toContain("Somchai");

    const alteredSignature = agreement.borrowerSignature.slice();
    alteredSignature[0] ^= 1;
    textarea.value = exportRecord({ ...agreement, borrowerSignature: alteredSignature });
    check.click();
    expect(container.querySelector(".agreement-checker__card--failure")?.textContent).toContain("This record was changed or is incomplete.");
    checker.destroy();
    clean();
  });

  it("reads an opened record file and reports malformed input", async () => {
    setLang("en");
    const { container, clean } = mount();
    const checker = mountRecordChecker(container);
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const choose = container.querySelector<HTMLButtonElement>(".agreement-checker__choose")!;
    expect(fileInput.accept).toContain("application/pdf");
    const clickFile = vi.spyOn(fileInput, "click");
    choose.click();
    expect(clickFile).toHaveBeenCalledOnce();
    const file = new File([JSON.stringify({ format: "CHIRP1", record: exportRecord(makeAgreement()) })], "loan.json", { type: "application/json" });
    Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
    fileInput.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(container.querySelector(".agreement-checker__card--success")?.textContent).toContain("Genuine and unchanged"));

    const pdfText = new File([`%PDF-1.4\n${exportRecord(makeAgreement())}\n%%EOF`], "loan.pdf", { type: "application/pdf" });
    Object.defineProperty(fileInput, "files", { configurable: true, value: [pdfText] });
    fileInput.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(container.querySelector(".agreement-checker__card--success")?.textContent).toContain("Genuine and unchanged"));

    const textarea = container.querySelector("textarea")!;
    textarea.value = "CHIRP1:abc";
    container.querySelector<HTMLDetailsElement>(".agreement-checker__paste")!.open = true;
    container.querySelector<HTMLTextAreaElement>("textarea")!.hidden = false;
    container.querySelector<HTMLButtonElement>(".agreement-checker__paste button")!.click();
    expect(container.querySelector(".agreement-checker__card--failure")?.textContent).toContain("This record was changed or is incomplete.");
    checker.destroy();
    clean();
  });
});
