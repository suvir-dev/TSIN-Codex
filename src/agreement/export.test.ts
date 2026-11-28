// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeTerms } from "./record";
import { exportRecord, generateKeyPair, signTerms } from "./crypto";
import { dayFromIsoDate, toHex } from "./types";
import type { SignedAgreement, Terms } from "./types";
import { findRecordText, mountRecordChecker, mountRecordExport, recordFile } from "./export";

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");

function makeAgreement(): SignedAgreement {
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
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  else Reflect.deleteProperty(URL, "createObjectURL");
});

describe("recordFile and findRecordText", () => {
  it("exports readable agreement fields and the signed record", () => {
    const agreement = makeAgreement();
    const file = recordFile(agreement);
    const json = JSON.parse(file.json);
    const record = exportRecord(agreement);
    expect(file.name).toBe(`chirp-agreement-${toHex(agreement.terms.agreementId)}.json`);
    expect(json).toMatchObject({
      format: "CHIRP1",
      agreementId: "0001020304050607",
      lenderName: "Somchai",
      borrowerName: "มะลิ",
      amount: 5_000,
      amountBaht: "฿5,000",
      firstDueDate: "2026-12-15",
      dueDates: ["2026-12-15", "2027-01-14", "2027-02-13", "2027-03-15", "2027-04-14"],
      totalRepaid: 5_500,
      totalRepaidBaht: "฿5,500",
      yearlyInterestRateFormatted: expect.stringMatching(/^\d+\.\d%$/),
      matchCode: expect.stringMatching(/^\d{3} \d{3}$/),
      lenderKeyLabel: expect.any(String),
      borrowerKeyLabel: expect.any(String),
      record,
    });
    expect(file.json).toContain("\n  \"record\"");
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
  it("renders a QR code and supports copy and JSON download", async () => {
    const { container, clean } = mount();
    const createObjectURL = vi.fn(() => "blob:test-record");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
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
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-record");
    view.destroy();
    clean();
  });

  it("shows a verified agreement and bilingual reason when its signature is tampered", () => {
    const agreement = makeAgreement();
    const { container, clean } = mount();
    const checker = mountRecordChecker(container);
    const textarea = container.querySelector("textarea")!;
    const check = container.querySelector("button")!;
    textarea.value = exportRecord(agreement);
    check.click();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Both signatures valid");
    expect(container.querySelector(".agreement-checker__details")?.textContent).toContain("Somchai");
    expect(container.querySelector(".agreement-checker__details")?.textContent).toContain("มะลิ");

    const alteredSignature = agreement.borrowerSignature.slice();
    alteredSignature[0] ^= 1;
    textarea.value = exportRecord({ ...agreement, borrowerSignature: alteredSignature });
    check.click();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("borrower's signature doesn't match");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("ลายเซ็นของผู้กู้");
    checker.destroy();
    clean();
  });

  it("reads an opened record file and reports malformed input", async () => {
    const { container, clean } = mount();
    const checker = mountRecordChecker(container);
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File([JSON.stringify({ record: exportRecord(makeAgreement()) })], "loan.json", { type: "application/json" });
    Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
    fileInput.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(container.querySelector('[role="status"]')?.textContent).toContain("Both signatures valid"));

    const textarea = container.querySelector("textarea")!;
    textarea.value = "CHIRP1:abc";
    container.querySelector("button")!.click();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("isn't a valid Chirp record");
    checker.destroy();
    clean();
  });
});
