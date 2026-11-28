/**
 * Signed record export (QR code and file) and "Check a record".
 * Owner: dev-1 (D4, after the lead's record/crypto PR). Styles in export.css.
 */
import { notImplemented } from "./not-implemented";
import type { SignedAgreement } from "./types";

/** File for "Download record": readable fields plus the CHIRP1 string, as JSON. */
export function recordFile(agreement: SignedAgreement): { name: string; json: string } {
  throw notImplemented("recordFile", agreement);
}

/** Finds a CHIRP1 record in pasted text or in a downloaded record file's contents. */
export function findRecordText(text: string): string | null {
  throw notImplemented("findRecordText", text);
}

/** Shows the record as a QR code with a "Download record" button. */
export function mountRecordExport(container: HTMLElement, agreement: SignedAgreement): { destroy(): void } {
  throw notImplemented("mountRecordExport", container, agreement);
}

/** "Check a record": paste or open a file, verify it, show the agreement and the result. */
export function mountRecordChecker(container: HTMLElement): { destroy(): void } {
  throw notImplemented("mountRecordChecker", container);
}
