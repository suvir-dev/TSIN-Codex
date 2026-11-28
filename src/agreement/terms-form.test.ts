// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayFromIsoDate, isoDateFromDay, LIMITS, type TermsInput } from "./types";
import { mountTermsForm } from "./terms-form";
import type { ScheduleInput, ScheduleField } from "./schedule";
import { setLang } from "./lang";

const VALID_TERMS: TermsInput = {
  lenderName: "Somchai",
  borrowerName: "Mali",
  amount: 5_000,
  instalments: 5,
  perInstalment: 1_100,
  daysBetween: 30,
  firstDueDate: dayFromIsoDate("2026-12-05")!,
  lateFee: 0,
};

const VALID_SCHEDULE: ScheduleInput = {
  lenderName: "Somchai",
  borrowerName: "Mali",
  amount: 5_000,
  ratePercent: 12,
  rateUnit: "year",
  repayLength: 5,
  repayUnit: "months",
  frequency: "monthly",
  firstDueDate: dayFromIsoDate("2026-12-05")!,
  lateFee: 0,
};

function mount(options?: Parameters<typeof mountTermsForm>[1]) {
  const container = document.createElement("div");
  document.body.append(container);
  const form = mountTermsForm(container, options);
  return { container, form, element: container.querySelector("form")! };
}

function inputFor(container: HTMLElement, field: ScheduleField): HTMLInputElement {
  return container.querySelector<HTMLInputElement>(`input[name="${field}"]`)!;
}

function edit(container: HTMLElement, field: ScheduleField, value: string | number): void {
  const input = inputFor(container, field);
  input.value = field === "firstDueDate" && typeof value === "number" ? isoDateFromDay(value) : String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function chooseFrequency(container: HTMLElement, frequency: string): void {
  container.querySelector<HTMLButtonElement>(`button[data-frequency="${frequency}"]`)!.click();
}

function unsureNote(container: HTMLElement, field: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-field="${field}"] .terms-form__unsure`)!;
}

describe("mountTermsForm", () => {
  afterEach(() => setLang("th"));

  it("shows only the chosen language in all form controls", () => {
    setLang("th");
    const { container, element, form } = mount();
    expect(element.classList.contains("terms-form")).toBe(true);
    expect(container.querySelectorAll("input")).toHaveLength(7);
    expect(container.querySelectorAll("select")).toHaveLength(2);
    expect(container.querySelectorAll("button[data-frequency]")).toHaveLength(5);
    expect(container.textContent).toContain("รายละเอียดเงินกู้");
    expect(container.textContent).not.toContain("Loan details");
    for (const field of ["lenderName", "borrowerName", "amount", "ratePercent", "repayLength", "firstDueDate", "lateFee"] as const) {
      const input = inputFor(container, field);
      const label = container.querySelector<HTMLLabelElement>(`label[for="${input.id}"]`);
      expect(label?.textContent).toBeTruthy();
      const errorId = `${input.id}-error`;
      expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(errorId);
      expect(container.querySelector(`#${errorId}`)?.getAttribute("aria-live")).toBe("polite");
    }
    expect(inputFor(container, "firstDueDate").type).toBe("date");
    expect(form.value()).toBeNull();
    expect(container.textContent).not.toMatch(/UTF-8|bytes|UTC|hash|payload/i);
    form.destroy();
    container.remove();

    setLang("en");
    const english = mount();
    expect(english.container.textContent).toContain("Loan details");
    expect(english.container.textContent).toContain("Lender name");
    expect(english.container.textContent).not.toMatch(/[\u0E00-\u0E7F]/);
    english.form.destroy();
    english.container.remove();
  });

  it("hides advanced date and fee options and only shows name counters near the limit", () => {
    const { container, form } = mount();
    const advanced = container.querySelector<HTMLDetailsElement>(".terms-form__more-options")!;
    expect(advanced.open).toBe(false);
    expect(advanced.textContent).toContain("ตัวเลือกเพิ่มเติม");
    const grid = container.querySelector(".terms-form__grid")!;
    expect(grid.children[grid.children.length - 2]).toBe(container.querySelector(".terms-form__summary"));
    expect(grid.lastElementChild).toBe(container.querySelector(".terms-form__more-options"));
    expect([...container.querySelectorAll<HTMLOutputElement>(".terms-form__counter")].every((counter) => counter.hidden)).toBe(true);
    edit(container, "lenderName", "A".repeat(LIMITS.nameBytes.max - 6));
    expect(container.querySelector<HTMLOutputElement>(".terms-form__counter")?.hidden).toBe(true);
    edit(container, "lenderName", "A".repeat(LIMITS.nameBytes.max - 5));
    expect(container.querySelector<HTMLOutputElement>(".terms-form__counter")?.hidden).toBe(false);
    form.fill({ lateFee: 25 });
    expect(advanced.open).toBe(true);
    advanced.open = false;
    form.fill({}, ["firstDueDate"]);
    expect(advanced.open).toBe(true);
    form.destroy();
    container.remove();
  });

  it("accepts old TermsInput fills and returns unchanged signed terms", () => {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    const { container, form, element } = mount({ onSubmit, onChange });
    form.fill(VALID_TERMS);
    expect(form.value()).toEqual(VALID_TERMS);
    expect(onChange).toHaveBeenLastCalledWith(VALID_TERMS, {});
    expect(container.querySelector(".terms-form__summary")?.textContent).toContain("฿5,500");
    expect(container.querySelector(".terms-form__summary")?.textContent).toContain("500");

    element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(onSubmit).toHaveBeenCalledWith(VALID_TERMS);
    form.destroy();
    container.remove();
  });

  it("updates the repayment summary and default first date as period and frequency change", () => {
    const { container, form } = mount();
    const today = Math.floor(Date.now() / 86_400_000);
    expect(inputFor(container, "firstDueDate").value).toBe(isoDateFromDay(today + 30));
    chooseFrequency(container, "weekly");
    expect(inputFor(container, "firstDueDate").value).toBe(isoDateFromDay(today + 7));

    form.fill(VALID_SCHEDULE);
    expect(form.value()?.instalments).toBe(5);
    expect(form.value()?.daysBetween).toBe(30);
    expect(container.querySelector(".terms-form__summary")?.textContent).toContain("5 งวด");

    // Weekly for a five-month term gives 21 payments, while an entered date stays fixed.
    chooseFrequency(container, "weekly");
    expect(inputFor(container, "firstDueDate").value).toBe(isoDateFromDay(dayFromIsoDate("2026-12-05")!));
    expect(form.value()?.instalments).toBe(21);
    expect(form.value()?.daysBetween).toBe(7);
    expect(container.querySelector(".terms-form__summary")?.textContent).toContain("21 งวด");

    // A manually chosen date stays fixed when other controls change.
    edit(container, "firstDueDate", dayFromIsoDate("2027-01-15")!);
    edit(container, "repayLength", 3);
    expect(inputFor(container, "firstDueDate").value).toBe("2027-01-15");
    form.destroy();
    container.remove();
  });

  it("validates limits, invalid text, and the daily payment count", () => {
    const { container, form } = mount();
    form.fill(VALID_SCHEDULE);
    edit(container, "amount", LIMITS.amount.max + 1);
    expect(form.value()).toBeNull();
    expect(form.errors().amount?.en).toContain("฿10,000,000");
    edit(container, "amount", 5_000);

    edit(container, "lateFee", LIMITS.lateFee.max + 1);
    expect(form.value()).toBeNull();
    expect(form.errors().lateFee).toBeDefined();
    edit(container, "lateFee", 0);

    edit(container, "ratePercent", "-1");
    expect(form.value()).toBeNull();
    expect(form.errors().ratePercent).toBeDefined();
    edit(container, "ratePercent", 12);

    edit(container, "repayLength", 121);
    container.querySelector<HTMLSelectElement>('select[name="repayUnit"]')!.value = "days";
    container.querySelector<HTMLSelectElement>('select[name="repayUnit"]')!.dispatchEvent(new Event("change", { bubbles: true }));
    chooseFrequency(container, "daily");
    expect(form.value()).toBeNull();
    expect(form.errors().repayLength?.en).toContain("Too many payments");
    form.destroy();
    container.remove();
  });

  it("fills partial schedule values and marks unsure fields until the person edits them", () => {
    const { container, form } = mount();
    form.fill(VALID_SCHEDULE);
    form.fill({ ratePercent: 1, rateUnit: "month", repayLength: 2, repayUnit: "months", frequency: "weekly" }, ["ratePercent", "frequency"]);
    expect(form.value()).toMatchObject({ lenderName: "Somchai", amount: 5_000, daysBetween: 7 });
    expect(unsureNote(container, "ratePercent").hidden).toBe(false);
    expect(unsureNote(container, "frequency").hidden).toBe(false);
    edit(container, "ratePercent", 1.25);
    expect(unsureNote(container, "ratePercent").hidden).toBe(true);
    expect(unsureNote(container, "frequency").hidden).toBe(false);
    form.destroy();
    container.remove();
  });

  it("preserves the old partial fill contract while retaining the entered flat rate", () => {
    const { container, form } = mount();
    form.fill(VALID_TERMS);
    form.fill({ lenderName: "New lender", amount: 6_000 }, ["lenderName", "amount"]);
    expect(form.value()?.lenderName).toBe("New lender");
    expect(form.value()?.amount).toBe(6_000);
    expect(form.value()?.instalments).toBe(5);
    expect(form.value()?.perInstalment).toBe(1_320);
    expect(unsureNote(container, "lenderName").hidden).toBe(false);
    edit(container, "lenderName", "Checked lender");
    expect(unsureNote(container, "lenderName").hidden).toBe(true);
    form.destroy();
    container.remove();
  });

  it("disables controls, focuses an input, and destroys its DOM", () => {
    const onSubmit = vi.fn();
    const { container, form, element } = mount({ onSubmit });
    form.fill(VALID_TERMS);
    form.setDisabled(true);
    expect(inputFor(container, "amount").disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(true);
    element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(onSubmit).not.toHaveBeenCalled();
    form.setDisabled(false);
    form.focus();
    expect(document.activeElement).toBe(inputFor(container, "lenderName"));
    form.destroy();
    expect(container.querySelector(".terms-form")).toBeNull();
    container.remove();
  });
});
