/**
 * Editable, mobile-friendly terms form with Thai/English labels.
 * Owner: dev-1 (D3). Styles in terms-form.css, imported by this module.
 */
import { notImplemented } from "./not-implemented";
import type { Bilingual, TermsField, TermsInput } from "./types";

export type TermsFormErrors = Partial<Record<TermsField, Bilingual>>;

export interface TermsFormOptions {
  /** Every edit: the valid terms, or null while any field is invalid, plus the current errors. */
  onChange?(terms: TermsInput | null, errors: TermsFormErrors): void;
  /** Form submitted (Enter / Go) with valid terms. */
  onSubmit?(terms: TermsInput): void;
}

export interface TermsForm {
  /** Loads values (e.g. from the AI), keeping other fields, and highlights the unsure ones. */
  fill(values: Partial<TermsInput>, unsure?: readonly TermsField[]): void;
  /** The valid terms, or null. */
  value(): TermsInput | null;
  errors(): TermsFormErrors;
  setDisabled(disabled: boolean): void;
  focus(): void;
  destroy(): void;
}

/** Renders the form into `container` and returns a handle. */
export function mountTermsForm(container: HTMLElement, options?: TermsFormOptions): TermsForm {
  throw notImplemented("mountTermsForm", container, options);
}
