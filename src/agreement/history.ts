/**
 * "My agreements": signed records kept in localStorage.
 * Owner: dev-1 (D6). Styles in history.css.
 */
import "./history.css";
import { exportRecord, verifySignedAgreement } from "./crypto";
import { recordFile } from "./export";
import { formatBaht, formatDate } from "./render";
import { dayFromUnixSeconds, dueDays, toHex } from "./types";
import type { SignedAgreement, SignerRole } from "./types";
import { getLang, tr } from "./lang";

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

export type HistoryFilter = "all" | SignerRole;

export interface HistoryCardInfo {
  direction: { th: string; en: string };
  counterparty: string;
  amount: number;
  nextAmount: number;
  nextDueDay: number;
  paymentNumber: number;
  paymentCount: number;
}

export interface HistoryCardModel {
  entry: HistoryEntry;
  agreement: SignedAgreement;
  info: HistoryCardInfo;
}

/** Schedule card details using the first unpaid-by-date instalment on or after today. */
export function historyCardInfo(terms: SignedAgreement["terms"], role: SignerRole, today: number): HistoryCardInfo {
  const schedule = dueDays(terms);
  const nextIndex = schedule.findIndex((day) => day >= today);
  const index = nextIndex === -1 ? schedule.length - 1 : nextIndex;
  return {
    direction: role === "lender"
      ? { th: "ให้ยืม", en: "You lent" }
      : { th: "ยืม", en: "You borrowed" },
    counterparty: role === "lender" ? terms.borrowerName : terms.lenderName,
    amount: terms.amount,
    nextAmount: terms.perInstalment,
    nextDueDay: schedule[index],
    paymentNumber: index + 1,
    paymentCount: schedule.length,
  };
}

/** Filters card models by either person's name and the phone's role. */
export function filterHistoryCards(cards: HistoryCardModel[], query: string, filter: HistoryFilter): HistoryCardModel[] {
  const needle = query.trim().toLocaleLowerCase();
  return cards.filter(({ entry, agreement, info }) => {
    const matchesRole = filter === "all" || entry.role === filter;
    const names = `${agreement.terms.lenderName} ${agreement.terms.borrowerName} ${info.counterparty}`.toLocaleLowerCase();
    return matchesRole && (!needle || names.includes(needle));
  });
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
  wrapper.lang = getLang();
  wrapper.textContent = tr({ th, en });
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
  const search = node("input", "agreement-history__search") as HTMLInputElement;
  search.type = "search";
  search.placeholder = tr({ th: "ค้นหาชื่อ", en: "Search by name" });
  search.setAttribute("aria-label", tr({ th: "ค้นหาชื่อ", en: "Search by name" }));
  const filters = node("div", "agreement-history__filters");
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", tr({ th: "ประเภทสัญญา", en: "Agreement type" }));
  let activeFilter: HistoryFilter = "all";
  const filterButtons = new Map<HistoryFilter, HTMLButtonElement>();
  const allFilter = actionButton("ทั้งหมด", "All", "history-button history-filter");
  const lentFilter = actionButton("ให้ยืม", "You lent", "history-button history-filter");
  const borrowedFilter = actionButton("ยืม", "You borrowed", "history-button history-filter");
  for (const [filter, button] of [["all", allFilter], ["lender", lentFilter], ["borrower", borrowedFilter]] as const) {
    button.setAttribute("aria-pressed", String(filter === activeFilter));
    button.addEventListener("click", () => {
      activeFilter = filter;
      for (const [key, item] of filterButtons) item.setAttribute("aria-pressed", String(key === activeFilter));
      refresh();
    });
    filterButtons.set(filter, button);
    filters.append(button);
  }
  const list = node("div", "agreement-history__list");
  const status = node("p", "agreement-history__status");
  status.setAttribute("role", "status");
  root.append(heading, search, filters, status, list);
  container.replaceChildren(root);
  let destroyed = false;

  const refresh = () => {
    if (destroyed) return;
    list.replaceChildren();
    status.replaceChildren();
    const today = dayFromUnixSeconds(Math.floor(Date.now() / 1_000));
    const cards: HistoryCardModel[] = listAgreements().flatMap((entry) => {
      const verified = verifySignedAgreement(entry.record);
      if (!verified.ok) return [];
      return [{ entry, agreement: verified.agreement, info: historyCardInfo(verified.agreement.terms, entry.role, today) }];
    });
    if (cards.length === 0) {
      const empty = node("p", "agreement-history__empty");
      empty.append(bilingual("ยังไม่มีสัญญา เริ่มทำข้อตกลงใหม่เพื่อบันทึกไว้ในโทรศัพท์นี้", "No agreements yet. Start a new agreement to save it on this phone."));
      list.append(empty);
      return;
    }

    const visibleCards = filterHistoryCards(cards, search.value, activeFilter);
    if (visibleCards.length === 0) {
      const empty = node("p", "agreement-history__empty");
      empty.append(bilingual("ไม่พบสัญญาที่ตรงกัน", "No matching agreements."));
      list.append(empty);
      return;
    }

    for (const { entry, agreement, info } of visibleCards) {
      const card = node("article", "agreement-history__entry");
      const open = actionButton(info.direction.th, info.direction.en, "history-card-open");
      open.setAttribute("aria-label", `${tr(info.direction)}: ${info.counterparty}, ${formatBaht(info.amount)}`);
      const names = node("strong", undefined, info.counterparty);
      const amount = node("span", "agreement-history__amount", formatBaht(info.amount));
      const dueDate = node("span", "agreement-history__due-date", `${formatDate(info.nextDueDay, getLang())} · ${formatBaht(info.nextAmount)}`);
      const payment = node("span", "agreement-history__payment", getLang() === "th"
        ? `งวดที่ ${info.paymentNumber} จาก ${info.paymentCount}`
        : `Payment ${info.paymentNumber} of ${info.paymentCount}`);
      const details = node("span", "agreement-history__card-details");
      details.append(names, amount, bilingual("งวดถัดไป", "Next payment"), dueDate, payment);
      open.append(details);
      const actions = node("div", "agreement-history__actions");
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
        const confirmation = node("div", "agreement-history__confirm");
        confirmation.setAttribute("role", "group");
        confirmation.append(bilingual("ลบบันทึกนี้ออกจากโทรศัพท์นี้?", "Delete this record from this phone?"));
        const yes = actionButton("ลบสัญญา", "Delete agreement", "history-button history-button--danger");
        const no = actionButton("เก็บไว้", "Keep it");
        yes.addEventListener("click", () => {
          deleteAgreement(entry.id);
          refresh();
        });
        no.addEventListener("click", () => confirmation.remove());
        confirmation.append(yes, no);
        status.replaceChildren(confirmation);
      };
      open.addEventListener("click", onOpen);
      exportButton.addEventListener("click", onExport);
      remove.addEventListener("click", onDelete);
      actions.append(open, exportButton, remove);
      card.append(open, actions);
      list.append(card);
    }
  };
  search.addEventListener("input", refresh);
  refresh();

  return {
    refresh,
    destroy() {
      destroyed = true;
      container.replaceChildren();
    },
  };
}
