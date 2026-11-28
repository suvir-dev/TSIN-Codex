/**
 * Signed record export (QR code and file) and "Check a record".
 * Owner: dev-1 (D4, after the lead's record/crypto PR). Styles in export.css.
 */
import QRCode from "qrcode";
import "./export.css";
import { exportRecord, keyLabel, matchCode, verifySignedAgreement } from "./crypto";
import { renderAgreement, formatBaht } from "./render";
import { findRedFlags, formatRate, yearlyInterestRate } from "./red-flags";
import { dueDays, isoDateFromDay, toHex, totalRepaid } from "./types";
import type { SignedAgreement } from "./types";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function bilingualText(th: string, en: string): HTMLElement {
  const wrapper = element("span", "export-bilingual");
  const thai = element("span", undefined, th);
  thai.lang = "th";
  const english = element("span", undefined, en);
  english.lang = "en";
  wrapper.append(thai, english);
  return wrapper;
}

function button(th: string, en: string, className = "export-button"): HTMLButtonElement {
  const node = element("button", className) as HTMLButtonElement;
  node.type = "button";
  node.append(bilingualText(th, en));
  return node;
}

/** File for "Download record": readable fields plus the CHIRP1 string, as JSON. */
export function recordFile(agreement: SignedAgreement): { name: string; json: string } {
  const terms = agreement.terms;
  const record = exportRecord(agreement);
  const total = totalRepaid(terms);
  const rate = yearlyInterestRate(terms);
  const id = toHex(terms.agreementId);
  const readable = {
    format: "CHIRP1",
    agreementId: id,
    createdAt: new Date(terms.createdAt * 1_000).toISOString(),
    lenderName: terms.lenderName,
    borrowerName: terms.borrowerName,
    amount: terms.amount,
    amountBaht: formatBaht(terms.amount),
    instalments: terms.instalments,
    perInstalment: terms.perInstalment,
    perInstalmentBaht: formatBaht(terms.perInstalment),
    daysBetween: terms.daysBetween,
    firstDueDate: isoDateFromDay(terms.firstDueDate),
    dueDates: dueDays(terms).map(isoDateFromDay),
    totalRepaid: total,
    totalRepaidBaht: formatBaht(total),
    yearlyInterestRate: rate,
    yearlyInterestRateFormatted: formatRate(rate),
    lateFee: terms.lateFee,
    lateFeeBaht: formatBaht(terms.lateFee),
    matchCode: matchCode(agreement.termsBytes),
    lenderKeyLabel: keyLabel(agreement.lenderKey),
    borrowerKeyLabel: keyLabel(agreement.borrowerKey),
    record,
  };
  return { name: `chirp-agreement-${id}.json`, json: JSON.stringify(readable, null, 2) };
}

/** Finds a CHIRP1 record in pasted text or in a downloaded record file's contents. */
export function findRecordText(text: string): string | null {
  if (typeof text !== "string") return null;
  return text.match(/CHIRP1:[A-Za-z0-9_-]+/)?.[0] ?? null;
}

/** Shows the record as a QR code with a "Download record" button. */
export function mountRecordExport(container: HTMLElement, agreement: SignedAgreement): { destroy(): void } {
  const root = element("section", "agreement-export");
  const heading = element("h3");
  heading.append(bilingualText("บันทึกสัญญาที่ลงนามแล้ว", "Signed agreement record"));
  const qr = element("div", "agreement-export__qr");
  const status = element("p", "agreement-export__status");
  status.setAttribute("role", "status");
  const actions = element("div", "agreement-export__actions");
  const downloadButton = button("ดาวน์โหลดบันทึก", "Download record");
  const copyButton = button("คัดลอกบันทึก", "Copy record");
  actions.append(downloadButton, copyButton);
  root.append(heading, qr, actions, status);
  container.replaceChildren(root);

  const record = exportRecord(agreement);
  let destroyed = false;
  void QRCode.toDataURL(record, { errorCorrectionLevel: "M", margin: 2, width: 256 })
    .then((url) => {
      if (destroyed) return;
      const image = element("img", "agreement-export__image");
      image.src = url;
      image.alt = "QR code for the signed agreement record";
      qr.replaceChildren(image);
    })
    .catch(() => {
      if (!destroyed) status.append(bilingualText("สร้างคิวอาร์โค้ดไม่ได้", "Could not create the QR code."));
    });

  const onDownload = () => {
    const file = recordFile(agreement);
    const blob = new Blob([file.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = element("a");
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
  };
  const onCopy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(record);
      status.replaceChildren(bilingualText("คัดลอกบันทึกแล้ว", "Record copied."));
    } catch {
      status.replaceChildren(bilingualText("คัดลอกไม่ได้ในเบราว์เซอร์นี้", "Copy is unavailable in this browser."));
    }
  };
  downloadButton.addEventListener("click", onDownload);
  copyButton.addEventListener("click", () => { void onCopy(); });

  return {
    destroy() {
      destroyed = true;
      downloadButton.removeEventListener("click", onDownload);
      container.replaceChildren();
    },
  };
}

/** "Check a record": paste or open a file, verify it, show the agreement and the result. */
export function mountRecordChecker(container: HTMLElement): { destroy(): void } {
  const root = element("section", "agreement-checker");
  const heading = element("h3");
  heading.append(bilingualText("ตรวจสอบบันทึกสัญญา", "Check an agreement record"));
  const textarea = element("textarea", "agreement-checker__input");
  textarea.rows = 5;
  textarea.setAttribute("aria-label", "Paste a CHIRP1 agreement record");
  textarea.placeholder = "CHIRP1:…";
  const fileInput = element("input", "agreement-checker__file") as HTMLInputElement;
  fileInput.type = "file";
  fileInput.accept = ".json,.txt,application/json,text/plain";
  fileInput.setAttribute("aria-label", "Open a record file");
  const checkButton = button("ตรวจสอบบันทึก", "Check record", "export-button export-button--primary");
  const status = element("div", "agreement-checker__status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const result = element("div", "agreement-checker__result");
  root.append(heading, textarea, fileInput, checkButton, status, result);
  container.replaceChildren(root);
  let destroyed = false;

  const showResult = (input: string) => {
    if (destroyed) return;
    const record = findRecordText(input);
    if (!record) {
      status.replaceChildren(bilingualText("ไม่พบบันทึก CHIRP1", "No CHIRP1 record was found."));
      result.replaceChildren();
      return;
    }
    const verification = verifySignedAgreement(record);
    if (!verification.ok) {
      status.replaceChildren(bilingualText(verification.th, verification.en));
      result.replaceChildren();
      return;
    }
    const agreementText = renderAgreement(verification.agreement.terms, verification.matchCode);
    const warningList = element("ul", "agreement-checker__warnings");
    for (const warning of findRedFlags(verification.agreement.terms, verification.agreement.terms.createdAt)) {
      const item = element("li");
      item.append(bilingualText(warning.th, warning.en));
      warningList.append(item);
    }
    const detail = element("div", "agreement-checker__details");
    const thai = element("pre", undefined, agreementText.th);
    thai.lang = "th";
    const english = element("pre", undefined, agreementText.en);
    english.lang = "en";
    detail.append(thai, english);
    if (warningList.childElementCount) detail.append(warningList);
    status.replaceChildren(bilingualText("ลายเซ็นทั้งสองถูกต้อง", "Both signatures valid"));
    result.replaceChildren(detail);
  };

  const onCheck = () => showResult(textarea.value);
  const onFile = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (destroyed) return;
      textarea.value = text;
      showResult(text);
    } catch {
      status.replaceChildren(bilingualText("เปิดไฟล์นี้ไม่ได้", "Could not read this file."));
      result.replaceChildren();
    }
  };
  checkButton.addEventListener("click", onCheck);
  fileInput.addEventListener("change", () => { void onFile(); });

  return {
    destroy() {
      destroyed = true;
      checkButton.removeEventListener("click", onCheck);
      container.replaceChildren();
    },
  };
}
