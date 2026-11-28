/**
 * Editable, mobile-friendly terms form with Thai/English labels.
 * Owner: dev-1 (D3). Styles in terms-form.css, imported by this module.
 */
import "./terms-form.css";
import {
  dayFromIsoDate,
  isoDateFromDay,
  LIMITS,
  normaliseName,
  TERMS_FIELDS,
  utf8Length,
} from "./types";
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

type NumericField = "amount" | "instalments" | "perInstalment" | "daysBetween" | "lateFee";
type NameField = "lenderName" | "borrowerName";

interface FieldDefinition {
  label: string;
  inputType: "text" | "date";
  help: string;
  numeric?: boolean;
}

const FIELD_DEFINITIONS: Record<TermsField, FieldDefinition> = {
  lenderName: { label: "Lender name / ชื่อผู้ให้กู้", inputType: "text", help: "1–30 UTF-8 bytes / 1–30 ไบต์ UTF-8" },
  borrowerName: { label: "Borrower name / ชื่อผู้กู้", inputType: "text", help: "1–30 UTF-8 bytes / 1–30 ไบต์ UTF-8" },
  amount: { label: "Amount lent (baht) / จำนวนเงินกู้ (บาท)", inputType: "text", help: "Whole baht / จำนวนเต็มบาท", numeric: true },
  instalments: { label: "Number of instalments / จำนวนงวด", inputType: "text", help: "Whole number / จำนวนเต็ม", numeric: true },
  perInstalment: { label: "Amount per instalment (baht) / จำนวนเงินต่องวด (บาท)", inputType: "text", help: "Whole baht / จำนวนเต็มบาท", numeric: true },
  daysBetween: { label: "Days between instalments / จำนวนวันระหว่างงวด", inputType: "text", help: "Whole number of days / จำนวนวันเต็ม", numeric: true },
  firstDueDate: { label: "First due date / วันครบกำหนดงวดแรก", inputType: "date", help: "UTC calendar date / วันที่ตามปฏิทิน UTC" },
  lateFee: { label: "Late fee per late instalment (baht) / ค่าปรับต่องวดที่ล่าช้า (บาท)", inputType: "text", help: "Enter 0 for no late fee / กรอก 0 หากไม่มีค่าปรับ", numeric: true },
};

const NUMERIC_LIMITS: Record<NumericField, { min: number; max: number }> = {
  amount: LIMITS.amount,
  instalments: LIMITS.instalments,
  perInstalment: LIMITS.perInstalment,
  daysBetween: LIMITS.daysBetween,
  lateFee: LIMITS.lateFee,
};

let nextFormId = 0;

function bilingual(en: string, th: string): Bilingual {
  return { en, th };
}

function cloneTerms(terms: TermsInput | null): TermsInput | null {
  return terms ? { ...terms } : null;
}

function cloneErrors(errors: TermsFormErrors): TermsFormErrors {
  return Object.fromEntries(
    Object.entries(errors).map(([field, error]) => [field, error ? { ...error } : error]),
  ) as TermsFormErrors;
}

/** Renders the form into `container` and returns a handle. */
export function mountTermsForm(container: HTMLElement, options: TermsFormOptions = {}): TermsForm {
  const prefix = `terms-form-${++nextFormId}`;
  const form = document.createElement("form");
  form.className = "terms-form";
  form.noValidate = true;

  const heading = document.createElement("h2");
  heading.className = "terms-form__heading";
  heading.textContent = "Loan terms / เงื่อนไขเงินกู้";

  const grid = document.createElement("div");
  grid.className = "terms-form__grid";

  const inputs = {} as Record<TermsField, HTMLInputElement>;
  const errorTextByField = {} as Record<TermsField, HTMLParagraphElement>;
  const helpByField = {} as Record<TermsField, HTMLParagraphElement>;
  const counters = {} as Partial<Record<NameField, HTMLOutputElement>>;
  const unsureNotes = {} as Record<TermsField, HTMLParagraphElement>;

  for (const field of TERMS_FIELDS) {
    const definition = FIELD_DEFINITIONS[field];
    const wrapper = document.createElement("div");
    wrapper.className = "terms-form__field";
    wrapper.dataset.field = field;

    const inputId = `${prefix}-${field}`;
    const label = document.createElement("label");
    label.className = "terms-form__label";
    label.htmlFor = inputId;
    label.textContent = definition.label;

    const input = document.createElement("input");
    input.id = inputId;
    input.name = field;
    input.type = definition.inputType;
    input.className = "terms-form__input";
    input.autocomplete = field === "lenderName" || field === "borrowerName" ? "name" : "off";
    if (definition.numeric) {
      input.inputMode = "numeric";
      input.pattern = "[0-9]*";
      input.autocomplete = "off";
    }
    input.setAttribute("aria-invalid", "false");
    inputs[field] = input;

    const help = document.createElement("p");
    help.id = `${inputId}-help`;
    help.className = "terms-form__help";
    help.textContent = definition.help;
    helpByField[field] = help;

    const error = document.createElement("p");
    error.id = `${inputId}-error`;
    error.className = "terms-form__error";
    error.setAttribute("aria-live", "polite");
    error.hidden = true;
    errorTextByField[field] = error;

    const unsure = document.createElement("p");
    unsure.className = "terms-form__unsure";
    unsure.textContent = "Please check this suggested value / โปรดตรวจสอบค่าที่แนะนำ";
    unsure.hidden = true;
    unsureNotes[field] = unsure;

    const describedBy = [help.id, error.id];
    if (field === "lenderName" || field === "borrowerName") {
      const counter = document.createElement("output");
      counter.id = `${inputId}-counter`;
      counter.className = "terms-form__counter";
      counter.htmlFor = inputId;
      counter.value = `0/${LIMITS.nameBytes.max}`;
      counter.setAttribute("aria-live", "polite");
      counters[field] = counter;
      describedBy.push(counter.id);

      const meta = document.createElement("div");
      meta.className = "terms-form__meta";
      meta.append(help, counter);
      wrapper.append(label, input, meta, error, unsure);
    } else {
      wrapper.append(label, input, help, error, unsure);
    }
    input.setAttribute("aria-describedby", describedBy.join(" "));
    grid.append(wrapper);
  }

  const submitButton = document.createElement("button");
  submitButton.type = "submit";
  submitButton.className = "terms-form__submit";
  submitButton.textContent = "Review terms / ตรวจสอบข้อตกลง";
  form.append(heading, grid, submitButton);
  container.replaceChildren(form);

  let currentValue: TermsInput | null = null;
  let currentErrors: TermsFormErrors = {};
  let disabled = false;
  let destroyed = false;
  let showAllErrors = false;
  const touched = new Set<TermsField>();
  const unsureFields = new Set<TermsField>();

  function setError(field: TermsField, error: Bilingual): void {
    currentErrors[field] = error;
  }

  function readName(field: NameField): string | null {
    const normalized = normaliseName(inputs[field].value);
    const byteCount = utf8Length(normalized);
    const counter = counters[field];
    if (counter) counter.value = `${byteCount}/${LIMITS.nameBytes.max}`;

    if (normalized.length === 0) {
      setError(field, bilingual("Enter a name.", "กรุณากรอกชื่อ"));
      return null;
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(normalized)) {
      setError(field, bilingual("A name cannot contain control characters.", "ชื่อห้ามมีอักขระควบคุม"));
      return null;
    }
    if (byteCount > LIMITS.nameBytes.max) {
      setError(field, bilingual("A name must be no more than 30 UTF-8 bytes.", "ชื่อต้องมีความยาวไม่เกิน 30 ไบต์ UTF-8"));
      return null;
    }
    return normalized;
  }

  function readInteger(field: NumericField): number | null {
    const raw = inputs[field].value.trim();
    const { min, max } = NUMERIC_LIMITS[field];
    if (raw.length === 0) {
      setError(field, bilingual("Enter a value.", "กรุณากรอกข้อมูล"));
      return null;
    }
    if (!/^[0-9]+$/.test(raw)) {
      setError(field, bilingual("Enter a whole number.", "กรุณากรอกจำนวนเต็ม"));
      return null;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      setError(field, bilingual(
        `Enter a value from ${min} to ${max}.`,
        `กรุณากรอกค่าระหว่าง ${min} ถึง ${max}`,
      ));
      return null;
    }
    return value;
  }

  function readFirstDueDate(): number | null {
    const raw = inputs.firstDueDate.value;
    if (!raw) {
      setError("firstDueDate", bilingual("Choose a first due date.", "กรุณาเลือกวันครบกำหนดงวดแรก"));
      return null;
    }
    const day = dayFromIsoDate(raw);
    if (day === null) {
      setError("firstDueDate", bilingual("Choose a valid calendar date.", "กรุณาเลือกวันที่ถูกต้อง"));
      return null;
    }
    const { min, max } = LIMITS.firstDueDate;
    if (day < min || day > max) {
      setError("firstDueDate", bilingual(
        `The date must be from ${min} to ${max} days after 1970-01-01.`,
        `วันที่ต้องอยู่ระหว่าง ${min} ถึง ${max} วันหลัง 1970-01-01`,
      ));
      return null;
    }
    return day;
  }

  function validate(): void {
    const nextErrors: TermsFormErrors = {};
    currentErrors = nextErrors;

    const lenderName = readName("lenderName");
    const borrowerName = readName("borrowerName");
    const amount = readInteger("amount");
    const instalments = readInteger("instalments");
    const perInstalment = readInteger("perInstalment");
    const daysBetween = readInteger("daysBetween");
    const firstDueDate = readFirstDueDate();
    const lateFee = readInteger("lateFee");

    currentValue = Object.keys(currentErrors).length === 0
      ? {
          lenderName: lenderName!,
          borrowerName: borrowerName!,
          amount: amount!,
          instalments: instalments!,
          perInstalment: perInstalment!,
          daysBetween: daysBetween!,
          firstDueDate: firstDueDate!,
          lateFee: lateFee!,
        }
      : null;
  }

  function updateView(): void {
    for (const field of TERMS_FIELDS) {
      const fieldError = currentErrors[field];
      const isVisible = Boolean(fieldError && (showAllErrors || touched.has(field)));
      errorTextByField[field].textContent = isVisible && fieldError ? `${fieldError.en} / ${fieldError.th}` : "";
      errorTextByField[field].hidden = !isVisible;
      inputs[field].setAttribute("aria-invalid", String(isVisible));
      const wrapper = inputs[field].closest<HTMLElement>(".terms-form__field");
      if (wrapper) wrapper.dataset.invalid = String(isVisible);
      unsureNotes[field].hidden = !unsureFields.has(field);
    }
    submitButton.disabled = disabled || currentValue === null;
    form.setAttribute("aria-disabled", String(disabled));
  }

  function refresh(notify: boolean): void {
    validate();
    updateView();
    if (notify) options.onChange?.(cloneTerms(currentValue), cloneErrors(currentErrors));
  }

  function handleInput(event: Event): void {
    if (destroyed) return;
    const target = event.target as HTMLInputElement;
    const field = target.name as TermsField;
    if (!TERMS_FIELDS.includes(field)) return;
    touched.add(field);
    unsureFields.delete(field);
    refresh(true);
  }

  form.addEventListener("input", handleInput);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (destroyed || disabled) return;
    showAllErrors = true;
    refresh(false);
    if (currentValue) options.onSubmit?.({ ...currentValue });
  });

  refresh(false);

  return {
    fill(values, unsure = []) {
      if (destroyed) return;
      for (const field of TERMS_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(values, field)) continue;
        const value = values[field];
        if (field === "firstDueDate") {
          try {
            inputs[field].value = isoDateFromDay(value as number);
          } catch {
            inputs[field].value = "";
          }
        } else {
          inputs[field].value = value === undefined || value === null ? "" : String(value);
        }
        touched.add(field);
      }
      unsureFields.clear();
      for (const field of unsure) unsureFields.add(field);
      showAllErrors = false;
      refresh(true);
    },
    value() {
      return cloneTerms(currentValue);
    },
    errors() {
      return cloneErrors(currentErrors);
    },
    setDisabled(value) {
      if (destroyed) return;
      disabled = value;
      for (const field of TERMS_FIELDS) inputs[field].disabled = value;
      updateView();
    },
    focus() {
      if (destroyed || disabled) return;
      const field = TERMS_FIELDS.find((candidate) => currentErrors[candidate]) ?? "lenderName";
      inputs[field].focus();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      form.removeEventListener("input", handleInput);
      form.remove();
    },
  };
}
