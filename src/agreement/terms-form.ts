/** Thai-first loan terms form. Styles live in terms-form.css. */
import "./terms-form.css";
import { dayFromIsoDate, isoDateFromDay, LIMITS, normaliseName, utf8Length } from "./types";
import type { Bilingual, TermsField, TermsInput } from "./types";
import { buildTerms, defaultFirstDueDate, interestFromTerms, toScheduleInput } from "./schedule";
import type { Frequency, ScheduleField, ScheduleInput } from "./schedule";
import { formatBaht, formatDate } from "./render";
import { getLang, tr } from "./lang";

export type TermsFormErrors = Partial<Record<TermsField | ScheduleField, Bilingual>>;

export interface TermsFormOptions {
  /** Every edit: valid signed terms or null, plus current field errors. */
  onChange?(terms: TermsInput | null, errors: TermsFormErrors): void;
  /** Form submitted with valid terms. */
  onSubmit?(terms: TermsInput): void;
}

export interface TermsForm {
  /** Loads values from either the schedule form or the legacy TermsInput shape. */
  fill(values: Partial<TermsInput> | Partial<ScheduleInput>, unsure?: readonly (TermsField | ScheduleField)[]): void;
  /** The valid terms, or null. */
  value(): TermsInput | null;
  errors(): TermsFormErrors;
  setDisabled(disabled: boolean): void;
  focus(): void;
  destroy(): void;
}

type TextField = "lenderName" | "borrowerName" | "amount" | "ratePercent" | "repayLength" | "firstDueDate" | "lateFee";
type InputField = ScheduleField;

const FIELD_LABELS: Record<TextField, [string, string]> = {
  lenderName: ["ชื่อผู้ให้กู้", "Lender name"],
  borrowerName: ["ชื่อผู้กู้", "Borrower name"],
  amount: ["จำนวนเงินกู้ (บาท)", "Amount lent (baht)"],
  ratePercent: ["อัตราดอกเบี้ย (%)", "Interest rate (%)"],
  repayLength: ["ระยะเวลาชำระคืน", "Repay over"],
  firstDueDate: ["วันชำระงวดแรก", "First payment date"],
  lateFee: ["ค่าปรับต่องวดที่จ่ายล่าช้า (บาท)", "Late fee per late payment (baht)"],
};

const FREQUENCIES: Array<{ value: Frequency; th: string; en: string }> = [
  { value: "daily", th: "ทุกวัน", en: "Daily" },
  { value: "weekly", th: "ทุกสัปดาห์", en: "Weekly" },
  { value: "biweekly", th: "ทุก 2 สัปดาห์", en: "Every 2 weeks" },
  { value: "monthly", th: "ทุกเดือน", en: "Monthly" },
  { value: "once", th: "ครั้งเดียว", en: "Once at the end" },
];

const SCHEDULE_KEYS: readonly ScheduleField[] = [
  "lenderName", "borrowerName", "amount", "ratePercent", "rateUnit", "repayLength", "repayUnit", "frequency", "firstDueDate", "lateFee",
];
const LEGACY_ONLY_KEYS: readonly TermsField[] = ["instalments", "perInstalment", "daysBetween"];
const DAY_MS = 86_400_000;
let nextFormId = 0;

function bi(th: string, en: string): HTMLElement {
  const wrapper = document.createElement("span");
  wrapper.className = "terms-form__bi";
  wrapper.lang = getLang();
  wrapper.textContent = tr({ th, en });
  return wrapper;
}

function formatCalculatedBaht(amount: number): string {
  const fixed = amount.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
  const [whole, fraction] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `฿${grouped}${fraction ? `.${fraction}` : ""}`;
}

function cloneTerms(terms: TermsInput | null): TermsInput | null {
  return terms ? { ...terms } : null;
}

function cloneErrors(errors: TermsFormErrors): TermsFormErrors {
  return Object.fromEntries(Object.entries(errors).map(([field, value]) => [field, value ? { ...value } : value])) as TermsFormErrors;
}

/** Renders a rate and repayment schedule form into the supplied container. */
export function mountTermsForm(container: HTMLElement, options: TermsFormOptions = {}): TermsForm {
  const prefix = `terms-form-${++nextFormId}`;
  const form = document.createElement("form");
  form.className = "terms-form";
  form.noValidate = true;
  const heading = document.createElement("h2");
  heading.append(bi("รายละเอียดเงินกู้", "Loan details"));

  const inputs = {} as Record<TextField, HTMLInputElement>;
  const selects = {} as Record<"rateUnit" | "repayUnit", HTMLSelectElement>;
  const wrappers = {} as Record<InputField, HTMLElement>;
  const errors = {} as Record<InputField, HTMLElement>;
  const unsureNotes = {} as Record<InputField, HTMLElement>;
  const counters = {} as Partial<Record<"lenderName" | "borrowerName", HTMLOutputElement>>;
  let frequency: Frequency = "monthly";

  const grid = document.createElement("div");
  grid.className = "terms-form__grid";

  const createField = (field: InputField, labelParts: [string, string], control: HTMLElement, helpParts: [string, string]): HTMLElement => {
    const wrapper = document.createElement("div");
    wrapper.className = "terms-form__field";
    wrapper.dataset.field = field;
    wrappers[field] = wrapper;
    const label = document.createElement("label");
    label.className = "terms-form__label";
    label.htmlFor = `${prefix}-${field}`;
    label.append(bi(labelParts[0], labelParts[1]));
    control.id = `${prefix}-${field}`;
    if (control instanceof HTMLInputElement) control.classList.add("terms-form__input");
    if (control instanceof HTMLSelectElement) control.classList.add("terms-form__select");
    const helpText = document.createElement("p");
    helpText.id = `${prefix}-${field}-help`;
    helpText.className = "terms-form__help";
    helpText.append(bi(helpParts[0], helpParts[1]));
    const error = document.createElement("p");
    error.id = `${prefix}-${field}-error`;
    error.className = "terms-form__error";
    error.setAttribute("aria-live", "polite");
    errors[field] = error;
    const unsure = document.createElement("p");
    unsure.className = "terms-form__unsure";
    unsure.append(bi("โปรดตรวจสอบค่านี้", "Please check this suggested value"));
    unsure.hidden = true;
    unsureNotes[field] = unsure;
    control.setAttribute("aria-describedby", `${helpText.id} ${error.id}`);
    control.setAttribute("aria-invalid", "false");
    wrapper.append(label, control, helpText, error, unsure);
    return wrapper;
  };

  const makeInput = (field: TextField, type: string, inputMode?: string): HTMLInputElement => {
    const input = document.createElement("input");
    input.type = type;
    input.name = field;
    input.autocomplete = field === "lenderName" || field === "borrowerName" ? "name" : "off";
    if (inputMode) input.inputMode = inputMode;
    inputs[field] = input;
    return input;
  };

  const lender = makeInput("lenderName", "text");
  lender.maxLength = 60;
  lender.autocomplete = "name";
  const lenderField = createField("lenderName", FIELD_LABELS.lenderName, lender, ["กรอกชื่อสั้น ๆ", "Enter a short name"]);
  const borrower = makeInput("borrowerName", "text");
  borrower.maxLength = 60;
  borrower.autocomplete = "name";
  const borrowerField = createField("borrowerName", FIELD_LABELS.borrowerName, borrower, ["กรอกชื่อสั้น ๆ", "Enter a short name"]);
  for (const field of ["lenderName", "borrowerName"] as const) {
    const counter = document.createElement("output");
    counter.className = "terms-form__counter";
    counter.value = `0/${LIMITS.nameBytes.max}`;
    counter.setAttribute("aria-live", "polite");
    counters[field] = counter;
    wrappers[field].append(counter);
  }
  const amount = makeInput("amount", "text", "numeric");
  amount.pattern = "[0-9]*";
  const amountField = createField("amount", FIELD_LABELS.amount, amount, ["จำนวนเต็มบาท", "Whole baht"]);

  const rate = makeInput("ratePercent", "text", "decimal");
  rate.value = "0";
  rate.placeholder = "0";
  const rateUnit = document.createElement("select");
  rateUnit.name = "rateUnit";
  selects.rateUnit = rateUnit;
  const rateUnitChoices: Array<[string, string, string]> = [
    ["month", "ต่อเดือน", "Per month"],
    ["year", "ต่อปี", "Per year"],
  ];
  for (const [value, th, en] of rateUnitChoices) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = tr({ th, en });
    option.lang = getLang();
    rateUnit.append(option);
  }
  rateUnit.value = "year";
  rateUnit.setAttribute("aria-label", tr({ th: "หน่วยอัตราดอกเบี้ย", en: "Interest rate unit" }));
  const rateField = createField("ratePercent", FIELD_LABELS.ratePercent, rate, ["กรอก 0 ได้", "Enter 0 for no interest"]);
  rateField.append(rateUnit);
  wrappers.rateUnit = rateField;
  errors.rateUnit = errors.ratePercent;
  unsureNotes.rateUnit = unsureNotes.ratePercent;

  const repayLength = makeInput("repayLength", "text", "numeric");
  repayLength.pattern = "[0-9]*";
  const repayUnit = document.createElement("select");
  repayUnit.name = "repayUnit";
  selects.repayUnit = repayUnit;
  const repayUnitChoices: Array<[string, string, string]> = [
    ["days", "วัน", "Days"],
    ["weeks", "สัปดาห์", "Weeks"],
    ["months", "เดือน", "Months"],
  ];
  for (const [value, label, enLabel] of repayUnitChoices) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = tr({ th: label, en: enLabel });
    option.lang = getLang();
    repayUnit.append(option);
  }
  repayUnit.value = "months";
  repayUnit.setAttribute("aria-label", tr({ th: "หน่วยระยะเวลาชำระ", en: "Repayment period unit" }));
  const durationField = createField("repayLength", FIELD_LABELS.repayLength, repayLength, ["กำหนดระยะเวลารวม", "Choose the full repayment period"]);
  durationField.append(repayUnit);
  wrappers.repayUnit = durationField;
  errors.repayUnit = errors.repayLength;
  unsureNotes.repayUnit = unsureNotes.repayLength;

  const frequencyWrapper = document.createElement("fieldset");
  frequencyWrapper.className = "terms-form__frequency terms-form__field";
  frequencyWrapper.dataset.field = "frequency";
  wrappers.frequency = frequencyWrapper;
  const frequencyLegend = document.createElement("legend");
  frequencyLegend.className = "terms-form__label";
  frequencyLegend.append(bi("ความถี่ในการชำระ", "How often to pay"));
  frequencyWrapper.append(frequencyLegend);
  const chips = document.createElement("div");
  chips.className = "terms-form__chips";
  const frequencyButtons = new Map<Frequency, HTMLButtonElement>();
  for (const choice of FREQUENCIES) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "terms-form__chip";
    chip.dataset.frequency = choice.value;
    chip.setAttribute("aria-pressed", String(choice.value === frequency));
    chip.append(bi(choice.th, choice.en));
    frequencyButtons.set(choice.value, chip);
    chips.append(chip);
  }
  frequencyWrapper.append(chips);
  const frequencyError = document.createElement("p");
  frequencyError.id = `${prefix}-frequency-error`;
  frequencyError.className = "terms-form__error";
  frequencyError.setAttribute("aria-live", "polite");
  frequencyWrapper.append(frequencyError);
  errors.frequency = frequencyError;
  const frequencyUnsure = document.createElement("p");
  frequencyUnsure.className = "terms-form__unsure";
  frequencyUnsure.append(bi("โปรดตรวจสอบความถี่นี้", "Please check this suggested frequency"));
  frequencyUnsure.hidden = true;
  unsureNotes.frequency = frequencyUnsure;
  frequencyWrapper.append(frequencyUnsure);
  const frequencyHelp = document.createElement("p");
  frequencyHelp.id = `${prefix}-frequency-help`;
  frequencyHelp.className = "terms-form__help";
  frequencyHelp.append(bi("ชำระครั้งเดียวคือจ่ายเมื่อครบกำหนด", "Once means one payment at the end"));
  frequencyWrapper.append(frequencyHelp);
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", tr({ th: "ความถี่ในการชำระ", en: "Payment frequency" }));
  chips.setAttribute("aria-describedby", `${frequencyHelp.id} ${frequencyError.id}`);

  const firstDueDate = makeInput("firstDueDate", "date");
  const firstDueField = createField("firstDueDate", FIELD_LABELS.firstDueDate, firstDueDate, ["กำหนดวันที่ต้องการ", "Choose the date you want"]);
  const lateFee = makeInput("lateFee", "text", "numeric");
  lateFee.pattern = "[0-9]*";
  lateFee.value = "0";
  const lateFeeField = createField("lateFee", FIELD_LABELS.lateFee, lateFee, ["กรอก 0 หากไม่มีค่าปรับ", "Enter 0 for no late fee"]);

  const moreOptions = document.createElement("details");
  moreOptions.className = "terms-form__more-options";
  const moreSummary = document.createElement("summary");
  moreSummary.append(bi("ตัวเลือกเพิ่มเติม", "More options"));
  moreOptions.append(moreSummary, firstDueField, lateFeeField);

  grid.append(lenderField, borrowerField, amountField, rateField, durationField, frequencyWrapper);

  const summary = document.createElement("section");
  summary.className = "terms-form__summary";
  summary.hidden = true;
  summary.setAttribute("aria-live", "polite");
  const summaryHeading = document.createElement("h3");
  summaryHeading.append(bi("สรุปการชำระ", "Payment summary"));
  const summaryText = document.createElement("div");
  summaryText.className = "terms-form__summary-text";
  const summaryError = document.createElement("p");
  summaryError.className = "terms-form__summary-error";
  summaryError.setAttribute("role", "alert");
  summary.append(summaryHeading, summaryText, summaryError);
  grid.append(summary, moreOptions);

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "terms-form__submit";
  submit.append(bi("ตรวจสอบข้อตกลง", "Review terms"));
  form.append(heading, grid, submit);
  container.replaceChildren(form);

  const today = Math.floor(Date.now() / DAY_MS);
  const defaultDate = defaultFirstDueDate("monthly", 30, today);
  firstDueDate.value = isoDateFromDay(defaultDate);
  repayLength.value = "1";

  const refreshDefaultDate = () => {
    if (touched.has("firstDueDate")) return;
    const length = Number(repayLength.value);
    if (!Number.isSafeInteger(length) || length < 1) return;
    const unitDays = selects.repayUnit.value === "months" ? 30 : selects.repayUnit.value === "weeks" ? 7 : 1;
    const repayDays = length * unitDays;
    if (!Number.isSafeInteger(repayDays)) return;
    firstDueDate.value = isoDateFromDay(defaultFirstDueDate(frequency, repayDays, today));
  };

  let currentValue: TermsInput | null = null;
  let currentErrors: TermsFormErrors = {};
  let disabled = false;
  let destroyed = false;
  let showAllErrors = false;
  const touched = new Set<InputField>();
  const unsureFields = new Set<InputField>();

  const readInput = (): { value: ScheduleInput | null; result?: ReturnType<typeof buildTerms>; errors: TermsFormErrors } => {
    const nextErrors: TermsFormErrors = {};
    const nameValue = (field: "lenderName" | "borrowerName") => {
      const clean = normaliseName(inputs[field].value);
      if (counters[field]) {
        const nameBytes = utf8Length(clean);
        counters[field]!.value = `${nameBytes}/${LIMITS.nameBytes.max}`;
        counters[field]!.hidden = nameBytes < LIMITS.nameBytes.max - 5;
      }
      if (!clean) nextErrors[field] = { en: "Enter a name.", th: "กรุณากรอกชื่อ" };
      else if (/^[\s\p{P}\p{S}]*$/u.test(clean)) nextErrors[field] = { en: "Enter a name with letters or numbers.", th: "กรุณากรอกชื่อที่มีตัวอักษรหรือตัวเลข" };
      else if (/[\u0000-\u001f\u007f-\u009f]/.test(clean)) {
        nextErrors[field] = { en: "Remove unusual marks from the name.", th: "กรุณาลบสัญลักษณ์ที่ไม่รองรับออกจากชื่อ" };
      } else if (utf8Length(clean) > LIMITS.nameBytes.max) {
        nextErrors[field] = { en: "Keep the name short so it fits on both phones.", th: "กรุณากรอกชื่อให้สั้นเพื่อให้แสดงได้บนโทรศัพท์ทั้งสองเครื่อง" };
      }
      return clean;
    };
    const parseInteger = (field: "amount" | "repayLength" | "lateFee"): number | null => {
      const raw = inputs[field].value.trim();
      if (!/^[0-9]+$/.test(raw)) {
        nextErrors[field] = { en: "Enter a whole number.", th: "กรุณากรอกจำนวนเต็ม" };
        return null;
      }
      const value = Number(raw);
      const min = field === "lateFee" ? LIMITS.lateFee.min : 1;
      const max = field === "amount" ? LIMITS.amount.max : field === "lateFee" ? LIMITS.lateFee.max : Number.MAX_SAFE_INTEGER;
      if (!Number.isSafeInteger(value) || value < min || value > max) {
        nextErrors[field] = { en: field === "amount" ? "Enter an amount from ฿1 to ฿10,000,000." : field === "lateFee" ? "Enter a late fee from ฿0 to ฿65,535." : "Enter at least 1.", th: field === "amount" ? "กรุณากรอกจำนวนเงินตั้งแต่ ฿1 ถึง ฿10,000,000" : field === "lateFee" ? "กรุณากรอกค่าปรับตั้งแต่ ฿0 ถึง ฿65,535" : "กรุณากรอกอย่างน้อย 1" };
        return null;
      }
      return value;
    };
    const lenderName = nameValue("lenderName");
    const borrowerName = nameValue("borrowerName");
    const amountValue = parseInteger("amount");
    const rateRaw = inputs.ratePercent.value.trim();
    const ratePercent = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(rateRaw) ? Number(rateRaw) : Number.NaN;
    if (!Number.isFinite(ratePercent) || ratePercent < 0) nextErrors.ratePercent = { en: "Enter a rate of 0% or more.", th: "กรุณากรอกอัตราดอกเบี้ยตั้งแต่ 0% ขึ้นไป" };
    const repayLengthValue = parseInteger("repayLength");
    const dateDay = dayFromIsoDate(firstDueDate.value);
    if (dateDay === null || dateDay < LIMITS.firstDueDate.min || dateDay > LIMITS.firstDueDate.max) {
      nextErrors.firstDueDate = { en: "Choose a valid first payment date.", th: "กรุณาเลือกวันครบกำหนดงวดแรกที่ถูกต้อง" };
    }
    const lateFeeValue = parseInteger("lateFee");
    if (Object.keys(nextErrors).length) return { value: null, errors: nextErrors };

    const schedule: ScheduleInput = {
      lenderName,
      borrowerName,
      amount: amountValue!,
      ratePercent,
      rateUnit: selects.rateUnit.value as ScheduleInput["rateUnit"],
      repayLength: repayLengthValue!,
      repayUnit: selects.repayUnit.value as ScheduleInput["repayUnit"],
      frequency,
      firstDueDate: dateDay!,
      lateFee: lateFeeValue!,
    };
    const result = buildTerms(schedule);
    if ("error" in result) {
      const field: InputField = result.error.en.includes("Too many payments") ? "repayLength" : "ratePercent";
      nextErrors[field] = result.error;
      return { value: null, result, errors: nextErrors };
    }
    return { value: schedule, result, errors: nextErrors };
  };

  const updateSummary = (result: ReturnType<typeof buildTerms> | undefined, error: Bilingual | undefined) => {
    summaryError.replaceChildren();
    summaryText.replaceChildren();
    summary.hidden = false;
    if (!result || "error" in result) {
      if (error) summaryError.append(bi(error.th, error.en));
      else summary.hidden = true;
      return;
    }
    const terms = result.terms;
    const lang = getLang();
    const actualTotal = terms.instalments * terms.perInstalment;
    const interest = interestFromTerms(terms);
    const dateStart = formatDate(result.breakdown.firstDueDate, lang);
    const dateEnd = formatDate(result.breakdown.lastDueDate, lang);
    const unit = selects.repayUnit.value;
    const freq = FREQUENCIES.find((choice) => choice.value === frequency)!;
    const rateUnit = tr(selects.rateUnit.value === "month" ? { th: "ต่อเดือน", en: "per month" } : { th: "ต่อปี", en: "per year" });
    const realRate = `${(interest.realYearlyRate * 100).toFixed(1)}%`;
    const interestAmount = formatCalculatedBaht(result.breakdown.totalInterest);
    const totalAmount = formatBaht(actualTotal);
    const duration = lang === "th"
      ? `${inputs.repayLength.value} ${unit === "days" ? "วัน" : unit === "weeks" ? "สัปดาห์" : "เดือน"}`
      : `${inputs.repayLength.value} ${unit}`;
    const frequencyText = tr(freq).toLowerCase();
    const pieces = lang === "th"
      ? [
        `${terms.borrowerName} ชำระ ${formatBaht(terms.perInstalment)} ${frequencyText} ${terms.instalments} งวด จาก ${dateStart} ถึง ${dateEnd} รวม ${totalAmount} เป็นดอกเบี้ย ${interestAmount}`,
        `กำหนดชำระทุก ${terms.daysBetween} วัน · ระยะเวลา ${duration} · อัตราที่กรอก ${ratePercentText()}% ${rateUnit} · ต้นทุนต่อปีจริงประมาณ ${realRate}`,
      ]
      : [
        `${terms.borrowerName} pays ${formatBaht(terms.perInstalment)} ${frequencyText} ${terms.instalments} times, ${dateStart} to ${dateEnd}. Total ${totalAmount}, of which ${interestAmount} is interest.`,
        `Payments every ${terms.daysBetween} days · over ${duration} · entered rate ${ratePercentText()}% ${rateUnit} · real yearly cost about ${realRate}.`,
      ];
    if (result.breakdown.roundingExtra > ROUNDING_DISPLAY_THRESHOLD) {
      pieces.push(lang === "th"
        ? `การปัดยอดเพิ่ม ${formatCalculatedBaht(result.breakdown.roundingExtra)}`
        : `Rounding added ${formatCalculatedBaht(result.breakdown.roundingExtra)}.`);
    }
    for (const text of pieces) {
      const line = document.createElement("p");
      line.textContent = text;
      summaryText.append(line);
    }
    function ratePercentText(): string {
      const value = Number(inputs.ratePercent.value);
      return Number.isFinite(value) ? String(value) : "0";
    }
  };

  const refresh = (notify: boolean) => {
    const validation = readInput();
    currentErrors = validation.errors;
    currentValue = validation.result && "terms" in validation.result ? { ...validation.result.terms } : null;
    for (const field of SCHEDULE_KEYS) {
      const errorField: ScheduleField = field === "rateUnit" ? "ratePercent" : field === "repayUnit" ? "repayLength" : field;
      const fieldError = currentErrors[errorField];
      const isVisible = Boolean(fieldError && (showAllErrors || touched.has(errorField)));
      errors[field].replaceChildren(isVisible && fieldError ? bi(fieldError.th, fieldError.en) : document.createTextNode(""));
      errors[field].hidden = !isVisible;
      wrappers[field].dataset.invalid = String(isVisible);
      const control = field === "rateUnit" ? selects.rateUnit : field === "repayUnit" ? selects.repayUnit : field === "frequency" ? chips : inputs[field as TextField];
      control.setAttribute("aria-invalid", String(isVisible));
      unsureNotes[field].hidden = !(unsureFields.has(field) || unsureFields.has(errorField));
    }
    for (const [value, chip] of frequencyButtons) chip.setAttribute("aria-pressed", String(value === frequency));
    submit.disabled = disabled || currentValue === null;
    for (const field of SCHEDULE_KEYS) {
      if (field === "rateUnit") selects.rateUnit.disabled = disabled;
      else if (field === "repayUnit") selects.repayUnit.disabled = disabled;
      else if (field === "frequency") for (const chip of frequencyButtons.values()) chip.disabled = disabled;
      else inputs[field as TextField].disabled = disabled;
    }
    const scheduleError = validation.result && "error" in validation.result ? validation.result.error : undefined;
    updateSummary(validation.result, scheduleError);
    if (notify) options.onChange?.(cloneTerms(currentValue), cloneErrors(currentErrors));
  };

  const handleInput = (event: Event) => {
    if (destroyed) return;
    const target = event.target as HTMLInputElement | HTMLSelectElement;
    const field = target.name as InputField;
    if (!SCHEDULE_KEYS.includes(field)) return;
    touched.add(field);
    unsureFields.delete(field);
    if (field === "repayLength" || field === "repayUnit") refreshDefaultDate();
    refresh(true);
  };
  const onFrequencyClick = (event: Event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-frequency]");
    if (!target) return;
    frequency = target.dataset.frequency as Frequency;
    touched.add("frequency");
    unsureFields.delete("frequency");
    refreshDefaultDate();
    refresh(true);
  };
  const onSubmit = (event: Event) => {
    event.preventDefault();
    if (destroyed || disabled) return;
    showAllErrors = true;
    refresh(false);
    if (currentValue) options.onSubmit?.({ ...currentValue });
  };
  form.addEventListener("input", handleInput);
  form.addEventListener("change", handleInput);
  chips.addEventListener("click", onFrequencyClick);
  form.addEventListener("submit", onSubmit);
  refresh(false);

  const setScheduleValue = (field: ScheduleField, value: unknown) => {
    if (field === "frequency") {
      if (typeof value === "string" && FREQUENCIES.some((choice) => choice.value === value)) frequency = value as Frequency;
    } else if (field === "rateUnit" || field === "repayUnit") {
      const select = selects[field];
      if (value !== undefined && value !== null) select.value = String(value);
    } else if (field in inputs) {
      const input = inputs[field as TextField];
      if (field === "firstDueDate" && typeof value === "number") input.value = isoDateFromDay(value);
      else input.value = value === undefined || value === null ? "" : String(value);
    }
  };

  const fallbackTerms = (legacy: Partial<TermsInput>): TermsInput => {
    const parsedAmount = Number(inputs.amount.value);
    const amountValue = Number.isSafeInteger(parsedAmount) && parsedAmount > 0 ? parsedAmount : 5_000;
    const prior = currentValue ?? {
      lenderName: inputs.lenderName.value || "Lender",
      borrowerName: inputs.borrowerName.value || "Borrower",
      amount: amountValue,
      instalments: 1,
      perInstalment: amountValue,
      daysBetween: 30,
      firstDueDate: dayFromIsoDate(firstDueDate.value) ?? defaultDate,
      lateFee: Number(lateFee.value) || 0,
    };
    return {
      ...prior,
      ...legacy,
      lenderName: legacy.lenderName ?? prior.lenderName,
      borrowerName: legacy.borrowerName ?? prior.borrowerName,
      amount: legacy.amount ?? prior.amount,
      instalments: legacy.instalments ?? prior.instalments,
      perInstalment: legacy.perInstalment ?? prior.perInstalment,
      daysBetween: legacy.daysBetween ?? prior.daysBetween,
      firstDueDate: legacy.firstDueDate ?? prior.firstDueDate,
      lateFee: legacy.lateFee ?? prior.lateFee,
    };
  };

  return {
    fill(values, unsure = []) {
      if (destroyed) return;
      const incoming = values as Partial<TermsInput> & Partial<ScheduleInput>;
      if (Object.prototype.hasOwnProperty.call(incoming, "firstDueDate")
        || Object.prototype.hasOwnProperty.call(incoming, "lateFee")
        || unsure.includes("firstDueDate")
        || unsure.includes("lateFee")) moreOptions.open = true;
      if (LEGACY_ONLY_KEYS.some((field) => Object.prototype.hasOwnProperty.call(incoming, field))) {
        const translated = toScheduleInput(fallbackTerms(incoming));
        for (const field of SCHEDULE_KEYS) setScheduleValue(field, translated[field]);
        // The visible rate model remains flat/simple; retain the exact legacy total after rounding.
        const legacyPer = incoming.perInstalment ?? currentValue?.perInstalment;
        const legacyCount = incoming.instalments ?? currentValue?.instalments;
        if (legacyPer !== undefined && legacyCount !== undefined && incoming.ratePercent === undefined) {
          const result = buildTerms(translated);
          if ("terms" in result && result.terms.perInstalment !== legacyPer) {
            const totalInterest = Math.max(0, legacyPer * legacyCount - translated.amount);
            const periodDays = translated.repayLength * (translated.repayUnit === "months" ? 30 : translated.repayUnit === "weeks" ? 7 : 1);
            translated.ratePercent = totalInterest === 0 ? 0 : totalInterest / translated.amount * 365 / periodDays * 100;
            setScheduleValue("ratePercent", translated.ratePercent);
          }
        }
      }
      for (const field of SCHEDULE_KEYS) {
        if (Object.prototype.hasOwnProperty.call(incoming, field)) setScheduleValue(field, incoming[field]);
      }
      if (Object.prototype.hasOwnProperty.call(incoming, "firstDueDate")) touched.add("firstDueDate");
      else refreshDefaultDate();
      unsureFields.clear();
      for (const field of unsure) {
        if (field === "instalments") unsureFields.add("repayLength");
        else if (field === "perInstalment") unsureFields.add("ratePercent");
        else if (field === "daysBetween") unsureFields.add("frequency");
        else if (SCHEDULE_KEYS.includes(field as ScheduleField)) unsureFields.add(field as ScheduleField);
      }
      for (const field of SCHEDULE_KEYS) if (Object.prototype.hasOwnProperty.call(incoming, field)) touched.add(field);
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
      refresh(false);
    },
    focus() {
      if (destroyed || disabled) return;
      const field = SCHEDULE_KEYS.find((candidate) => currentErrors[candidate] && candidate in inputs) as TextField | undefined;
      (field ? inputs[field] : inputs.lenderName).focus();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      form.removeEventListener("input", handleInput);
      form.removeEventListener("change", handleInput);
      form.removeEventListener("submit", onSubmit);
      chips.removeEventListener("click", onFrequencyClick);
      form.remove();
    },
  };
}

const ROUNDING_DISPLAY_THRESHOLD = 0.005;
