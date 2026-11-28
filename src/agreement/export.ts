/**
 * Signed record export (QR code and file) and "Check a record".
 * Owner: dev-1 (D4, after the lead's record/crypto PR). Styles in export.css.
 */
import QRCode from "qrcode";
import "./export.css";
import { exportRecord, matchCode, verifySignedAgreement } from "./crypto";
import { renderAgreement, formatBaht, formatDate } from "./render";
import { findRedFlags, formatRate } from "./red-flags";
import { agreementSummary } from "./summary";
import { buildTerms, interestFromTerms, toScheduleInput } from "./schedule";
import { dayFromUnixSeconds, dueDays, isoDateFromDay, totalRepaid } from "./types";
import type { SignedAgreement } from "./types";
import { getLang, tr } from "./lang";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function bilingualText(th: string, en: string): HTMLElement {
  const wrapper = element("span", "export-bilingual");
  wrapper.lang = getLang();
  wrapper.textContent = tr({ th, en });
  return wrapper;
}

function button(th: string, en: string, className = "export-button"): HTMLButtonElement {
  const node = element("button", className) as HTMLButtonElement;
  node.type = "button";
  node.append(bilingualText(th, en));
  return node;
}

function filenameSafeName(name: string): string {
  const safe = name.normalize("NFC").trim()
    .replace(/[^\p{L}\p{M}\p{N} _-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return safe || "borrower";
}

function thailandTimestamp(seconds: number): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(seconds * 1_000));
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${Number(value("day"))} ${value("month")} ${value("year")}, ${value("hour")}:${value("minute")} Thailand time`;
}

function signedPayments(terms: SignedAgreement["terms"]): Array<{ number: number; dueDate: string; dueDateThai: string; amount: string }> {
  // Rebuild when the current schedule model represents this record exactly; keep
  // the signed fields as the source of truth for older or unusual intervals.
  try {
    const built = buildTerms(toScheduleInput(terms));
    if ("terms" in built) {
      const rebuilt = built.terms;
      const sameSchedule = rebuilt.amount === terms.amount
        && rebuilt.instalments === terms.instalments
        && rebuilt.perInstalment === terms.perInstalment
        && rebuilt.daysBetween === terms.daysBetween
        && rebuilt.firstDueDate === terms.firstDueDate
        && rebuilt.lateFee === terms.lateFee;
      if (sameSchedule) {
        return built.breakdown.payments.map((payment) => ({
          number: payment.number,
          dueDate: isoDateFromDay(payment.dueDate),
          dueDateThai: formatDate(payment.dueDate, "th"),
          amount: formatBaht(payment.amount),
        }));
      }
    }
  } catch {
    // Older records may not map to the current schedule form's choices.
  }
  return dueDays(terms).map((dueDate, index) => ({
    number: index + 1,
    dueDate: isoDateFromDay(dueDate),
    dueDateThai: formatDate(dueDate, "th"),
    amount: formatBaht(terms.perInstalment),
  }));
}

/** File for "Download record": readable signed terms plus the original record. */
export function recordFile(agreement: SignedAgreement): { name: string; json: string } {
  const terms = agreement.terms;
  const record = exportRecord(agreement);
  const total = totalRepaid(terms);
  const interest = interestFromTerms(terms);
  const readable = {
    document: "สัญญากู้ยืมเงิน Chirp / Chirp loan agreement",
    status: "ลงนามแล้วทั้งสองฝ่าย / Signed by both people",
    summary: agreementSummary(terms),
    lender: terms.lenderName,
    borrower: terms.borrowerName,
    amountLent: formatBaht(terms.amount),
    totalInterest: formatBaht(interest.totalInterest),
    totalToRepay: formatBaht(total),
    realYearlyCost: `about ${formatRate(interest.realYearlyRate)} a year`,
    lateFee: terms.lateFee === 0 ? "None" : `${formatBaht(terms.lateFee)} per late payment`,
    payments: signedPayments(terms),
    matchCode: matchCode(agreement.termsBytes),
    signedAt: thailandTimestamp(terms.createdAt),
    howToCheck: {
      th: "เปิด Chirp → ตรวจสอบบันทึก → เลือกไฟล์นี้ อย่าแก้บรรทัดบันทึกด้านล่าง การเปลี่ยนแปลงจะทำให้ตรวจไม่ผ่าน",
      en: "Open Chirp → Check a record → choose this file. Don't edit the record line below; any change makes the check fail.",
    },
    fileVersion: 2,
    record,
  };
  const date = isoDateFromDay(dayFromUnixSeconds(terms.createdAt));
  const borrower = filenameSafeName(terms.borrowerName);
  return { name: `chirp-agreement-${date}-${borrower}.json`, json: JSON.stringify(readable, null, 2) };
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
      image.alt = tr({ th: "คิวอาร์โค้ดของบันทึกสัญญาที่ลงนามแล้ว", en: "QR code for the signed agreement record" });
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
  const chooseFile = button("เลือกไฟล์", "Choose a file", "export-button export-button--primary agreement-checker__choose");
  chooseFile.setAttribute("aria-label", tr({ th: "เลือกไฟล์", en: "Choose a file" }));
  const textarea = element("textarea", "agreement-checker__input");
  textarea.rows = 5;
  textarea.setAttribute("aria-label", tr({ th: "วางข้อความจากบันทึก", en: "Paste text from a record" }));
  textarea.placeholder = tr({ th: "วางข้อความจากบันทึกที่นี่", en: "Paste text from a record here" });
  const fileInput = element("input", "agreement-checker__file") as HTMLInputElement;
  fileInput.type = "file";
  fileInput.accept = ".json,.txt,application/json,text/plain";
  fileInput.setAttribute("aria-label", tr({ th: "เลือกไฟล์บันทึก", en: "Choose a record file" }));
  const pasteDetails = element("details", "agreement-checker__paste");
  const pasteSummary = element("summary");
  pasteSummary.append(bilingualText("หรือวางข้อความแทน", "Or paste the text instead"));
  const checkButton = button("ตรวจสอบข้อความ", "Check pasted text", "export-button");
  checkButton.hidden = true;
  textarea.hidden = true;
  pasteDetails.append(pasteSummary, textarea, checkButton);
  const result = element("div", "agreement-checker__result");
  result.setAttribute("aria-live", "polite");
  root.append(heading, chooseFile, fileInput, pasteDetails, result);
  container.replaceChildren(root);
  let destroyed = false;

  const showFailure = (message?: { th: string; en: string }) => {
    const card = element("article", "agreement-checker__card agreement-checker__card--failure");
    card.setAttribute("role", "status");
    card.append(bilingualText("บันทึกนี้ถูกแก้ไขหรือไม่ครบถ้วน", "This record was changed or is incomplete."));
    if (message) {
      const reason = element("p", "agreement-checker__reason");
      reason.append(bilingualText(message.th, message.en));
      card.append(reason);
    } else {
      const next = element("p", "agreement-checker__reason");
      next.append(bilingualText("เลือกไฟล์เดิม หรือขอให้อีกฝ่ายส่งบันทึกให้อีกครั้ง", "Choose the original file or ask the other person to send the record again."));
      card.append(next);
    }
    const identity = element("p", "agreement-checker__identity-note");
    identity.append(bilingualText(
      "การตรวจนี้ดูว่าบันทึกถูกแก้ไขหรือไม่ และลายเซ็นตรงกันหรือไม่ แต่ยืนยันตัวตนของผู้ลงนามไม่ได้",
      "This check looks for changes and matching signatures. It does not prove who the people really are.",
    ));
    card.append(identity);
    result.replaceChildren(card);
  };

  const showResult = (input: string) => {
    if (destroyed) return;
    const record = findRecordText(input);
    if (!record) {
      showFailure();
      return;
    }
    const verification = verifySignedAgreement(record);
    if (!verification.ok) {
      showFailure(verification);
      return;
    }
    const terms = verification.agreement.terms;
    const summary = agreementSummary(terms);
    const card = element("article", "agreement-checker__card agreement-checker__card--success");
    card.setAttribute("role", "status");
    card.append(bilingualText(
      `บันทึกแท้และไม่ถูกแก้ไข ลงนามโดย ${terms.lenderName} และ ${terms.borrowerName}`,
      `Genuine and unchanged, signed by ${terms.lenderName} and ${terms.borrowerName}`,
    ));
    const summaryBlock = element("p", "agreement-checker__summary");
    summaryBlock.append(bilingualText(summary.th, summary.en));
    card.append(summaryBlock);
    const identity = element("p", "agreement-checker__identity-note");
    identity.append(bilingualText(
      "การตรวจนี้ดูว่าบันทึกถูกแก้ไขหรือไม่ และลายเซ็นตรงกันหรือไม่ แต่ยืนยันตัวตนของผู้ลงนามไม่ได้",
      "This check looks for changes and matching signatures. It does not prove who the people really are.",
    ));
    card.append(identity);
    const warningList = element("ul", "agreement-checker__warnings");
    for (const warning of findRedFlags(terms, terms.createdAt)) {
      const item = element("li");
      item.append(bilingualText(warning.th, warning.en));
      warningList.append(item);
    }
    if (warningList.childElementCount) card.append(warningList);
    const signedTerms = element("details", "agreement-checker__full-terms");
    const signedTermsSummary = element("summary");
    signedTermsSummary.append(bilingualText("ดูรายละเอียดสัญญา", "View agreement details"));
    const agreementText = renderAgreement(terms, verification.matchCode);
    const selectedAgreement = element("pre");
    selectedAgreement.lang = getLang();
    selectedAgreement.textContent = agreementText[getLang()];
    signedTerms.append(signedTermsSummary, selectedAgreement);
    card.append(signedTerms);
    result.replaceChildren(card);
  };

  const onCheck = () => showResult(textarea.value);
  const onChooseFile = () => fileInput.click();
  const onFile = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (destroyed) return;
      textarea.value = text;
      showResult(text);
    } catch {
      showFailure({ th: "เปิดไฟล์นี้ไม่ได้ เลือกไฟล์อื่นหรือลองอีกครั้ง", en: "This file could not be opened. Choose another file or try again." });
    }
  };
  chooseFile.addEventListener("click", onChooseFile);
  checkButton.addEventListener("click", onCheck);
  fileInput.addEventListener("change", onFile);
  pasteDetails.addEventListener("toggle", () => {
    textarea.hidden = !pasteDetails.open;
    checkButton.hidden = !pasteDetails.open;
  });

  return {
    destroy() {
      destroyed = true;
      chooseFile.removeEventListener("click", onChooseFile);
      checkButton.removeEventListener("click", onCheck);
      fileInput.removeEventListener("change", onFile);
      container.replaceChildren();
    },
  };
}
