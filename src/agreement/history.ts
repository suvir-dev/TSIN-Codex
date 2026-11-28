/**
 * "My agreements": signed records kept in localStorage.
 * Owner: dev-1 (D6). Styles in history.css.
 */
import { notImplemented } from "./not-implemented";
import type { SignedAgreement, SignerRole } from "./types";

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

/** Saves (or replaces) an agreement in this phone's history. */
export function saveAgreement(agreement: SignedAgreement, role: SignerRole, storage?: Storage): HistoryEntry {
  throw notImplemented("saveAgreement", agreement, role, storage);
}

/** Newest first. */
export function listAgreements(storage?: Storage): HistoryEntry[] {
  throw notImplemented("listAgreements", storage);
}

export function deleteAgreement(id: string, storage?: Storage): void {
  throw notImplemented("deleteAgreement", id, storage);
}

/** The "My agreements" list with open, export and delete. */
export function mountHistory(
  container: HTMLElement,
  options: { onOpen(agreement: SignedAgreement, entry: HistoryEntry): void },
): { refresh(): void; destroy(): void } {
  throw notImplemented("mountHistory", container, options);
}
