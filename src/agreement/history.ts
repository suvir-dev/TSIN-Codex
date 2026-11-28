/**
 * "My agreements": signed records kept in localStorage.
 * Owner: dev-1 (D6). Styles in history.css.
 */
import "./history.css";
import { exportRecord, verifySignedAgreement } from "./crypto";
import { recordFile } from "./export";
import { formatBaht, formatDate } from "./render";
import { dayFromUnixSeconds, toHex } from "./types";
import type { SignedAgreement, SignerRole } from "./types";

const STORAGE_KEY = "chirp.history.v1";

export interface HistoryEntry {
  /** Agreement ID as hex. */
  id: string;
  /** This phone's role in the agreement. */
  role: SignerRole;
  /** Unix milliseconds. */
  savedAt: number;
  /** The CHIRP1 record. */
  record: string;
}

function storageOrDefault(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function isHistoryEntry(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<HistoryEntry>;
  return typeof entry.id === "string"
    && /^[0-9a-f]{16}$/.test(entry.id)
    && (entry.role === "lender" || entry.role === "borrower")
    && typeof entry.savedAt === "number"
    && Number.isFinite(entry.savedAt)
    && typeof entry.record === "string"
    && entry.record.startsWith("CHIRP1:");
}

function readEntries(storage?: Storage): HistoryEntry[] {
  const target = storageOrDefault(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isHistoryEntry).filter((entry) => {
      const result = verifySignedAgreement(entry.record);
      return result.ok && toHex(result.agreement.terms.agreementId) === entry.id;
    });
  } catch {
    return [];
  }
}

function writeEntries(entries: HistoryEntry[], storage?: Storage): void {
  const target = storageOrDefault(storage);
  if (!target) return;
  try {
    target.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage can be disabled or full; a completed agreement should still work.
  }
}

/** Saves (or replaces) an agreement in this phone's history. */
export function saveAgreement(agreement: SignedAgreement, role: SignerRole, storage?: Storage): HistoryEntry {
  if (role !== "lender" && role !== "borrower") throw new TypeError("Role must be lender or borrower.");
  const entry: HistoryEntry = {
    id: toHex(agreement.terms.agreementId),
    role,
    savedAt: Date.now(),
    record: exportRecord(agreement),
  };
  const entries = readEntries(storage).filter((current) => current.id !== entry.id);
  entries.push(entry);
  entries.sort((a, b) => b.savedAt - a.savedAt || a.id.localeCompare(b.id));
  writeEntries(entries, storage);
  return entry;
}

/** Newest first. */
export function listAgreements(storage?: Storage): HistoryEntry[] {
  return readEntries(storage).sort((a, b) => b.savedAt - a.savedAt || a.id.localeCompare(b.id));
}

export function deleteAgreement(id: string, storage?: Storage): void {
  writeEntries(readEntries(storage).filter((entry) => entry.id !== id), storage);
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function bilingual(th: string, en: string): HTMLElement {
  const wrapper = node("span", "history-bilingual");
  const thai = node("span", undefined, th);
  thai.lang = "th";
  const english = node("span", undefined, en);
  english.lang = "en";
  wrapper.append(thai, english);
  return wrapper;
}

function actionButton(th: string, en: string, className = "history-button"): HTMLButtonElement {
  const button = node("button", className) as HTMLButtonElement;
  button.type = "button";
  button.append(bilingual(th, en));
  return button;
}

function downloadAgreement(agreement: SignedAgreement): void {
  const file = recordFile(agreement);
  const url = URL.createObjectURL(new Blob([file.json], { type: "application/json;charset=utf-8" }));
  const link = node("a");
  link.href = url;
  link.download = file.name;
  link.click();
  URL.revokeObjectURL(url);
}

/** The "My agreements" list with open, export and delete. */
export function mountHistory(
  container: HTMLElement,
  options: { onOpen(agreement: SignedAgreement, entry: HistoryEntry): void },
): { refresh(): void; destroy(): void } {
  const root = node("section", "agreement-history");
  const heading = node("h2");
  heading.append(bilingual("สัญญาของฉัน", "My agreements"));
  const list = node("div", "agreement-history__list");
  const status = node("p", "agreement-history__status");
  status.setAttribute("role", "status");
  root.append(heading, status, list);
  container.replaceChildren(root);
  let destroyed = false;

  const refresh = () => {
    if (destroyed) return;
    list.replaceChildren();
    const entries = listAgreements();
    if (entries.length === 0) {
      const empty = node("p", "agreement-history__empty");
      empty.append(bilingual("ยังไม่มีบันทึกสัญญาในโทรศัพท์นี้", "No saved agreements on this phone yet."));
      list.append(empty);
      return;
    }

    for (const entry of entries) {
      const verified = verifySignedAgreement(entry.record);
      if (!verified.ok) continue;
      const agreement = verified.agreement;
      const card = node("article", "agreement-history__entry");
      const names = node("h3", undefined, `${agreement.terms.lenderName} → ${agreement.terms.borrowerName}`);
      const details = node("p", "agreement-history__details");
      const date = formatDate(dayFromUnixSeconds(agreement.terms.createdAt), "en");
      details.append(
        document.createTextNode(`${formatBaht(agreement.terms.amount)} · ${date} · `),
        bilingual(entry.role === "lender" ? "ผู้ให้กู้" : "ผู้กู้", entry.role === "lender" ? "Lender" : "Borrower"),
      );
      const actions = node("div", "agreement-history__actions");
      const open = actionButton("เปิด", "Open", "history-button history-button--primary");
      const exportButton = actionButton("ส่งออก", "Export");
      const remove = actionButton("ลบ", "Delete", "history-button history-button--danger");
      const onOpen = () => options.onOpen(agreement, entry);
      const onExport = () => {
        try {
          downloadAgreement(agreement);
          status.replaceChildren(bilingual("ดาวน์โหลดบันทึกแล้ว", "Record download started."));
        } catch {
          status.replaceChildren(bilingual("ดาวน์โหลดไม่ได้ในเบราว์เซอร์นี้", "Download is unavailable in this browser."));
        }
      };
      const onDelete = () => {
        let confirmed = false;
        try {
          confirmed = window.confirm("ลบบันทึกนี้ออกจากโทรศัพท์นี้?\nDelete this record from this phone?");
        } catch {
          confirmed = false;
        }
        if (confirmed) {
          deleteAgreement(entry.id);
          refresh();
        }
      };
      open.addEventListener("click", onOpen);
      exportButton.addEventListener("click", onExport);
      remove.addEventListener("click", onDelete);
      actions.append(open, exportButton, remove);
      card.append(names, details, actions);
      list.append(card);
    }
  };
  refresh();

  return {
    refresh,
    destroy() {
      destroyed = true;
      container.replaceChildren();
    },
  };
}
