// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { dayFromIsoDate, isoDateFromDay, LIMITS, TERMS_FIELDS, type TermsField, type TermsInput } from "./types";
import { mountTermsForm } from "./terms-form";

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

function mount(options?: Parameters<typeof mountTermsForm>[1]) {
  const container = document.createElement("div");
  document.body.append(container);
  const form = mountTermsForm(container, options);
  return { container, form, element: container.querySelector("form")! };
}

function inputFor(container: HTMLElement, field: TermsField): HTMLInputElement {
  return container.querySelector<HTMLInputElement>(`input[name="${field}"]`)!;
}

function edit(container: HTMLElement, field: TermsField, value: string | number): void {
  const input = inputFor(container, field);
  input.value = field === "firstDueDate" && typeof value === "number" ? isoDateFromDay(value) : String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("mountTermsForm", () => {
  it("renders a labelled control for every terms field with accessible error descriptions", () => {
    const { container, element, form } = mount();
    expect(element.classList.contains("terms-form")).toBe(true);
    expect(container.querySelectorAll("input")).toHaveLength(TERMS_FIELDS.length);
    for (const field of TERMS_FIELDS) {
      const input = inputFor(container, field);
      const label = container.querySelector<HTMLLabelElement>(`label[for="${input.id}"]`);
      const errorId = `${input.id}-error`;
      expect(label?.textContent).toBeTruthy();
      expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(errorId);
      expect(container.querySelector(`#${errorId}`)?.getAttribute("aria-live")).toBe("polite");
    }
    expect(inputFor(container, "firstDueDate").type).toBe("date");
    for (const field of ["amount", "perInstalment", "lateFee"] as const) {
      expect(inputFor(container, field).inputMode).toBe("numeric");
    }
    expect(form.value()).toBeNull();
    form.destroy();
  });

  it("loads all fields, converts the date, returns a copy, and submits valid terms", () => {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    const { container, form, element } = mount({ onSubmit, onChange });
    form.fill(VALID_TERMS);

    expect(form.value()).toEqual(VALID_TERMS);
    expect(inputFor(container, "firstDueDate").value).toBe("2026-12-05");
    expect(onChange).toHaveBeenLastCalledWith(VALID_TERMS, {});

    const copy = form.value()!;
    copy.amount = 1;
    expect(form.value()?.amount).toBe(5_000);

    element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(onSubmit).toHaveBeenCalledWith(VALID_TERMS);
    form.destroy();
  });

  it("validates every numeric and date limit at its edges", () => {
    const { container, form } = mount();
    form.fill(VALID_TERMS);

    const limits = [
      ["amount", LIMITS.amount.min, LIMITS.amount.max],
      ["instalments", LIMITS.instalments.min, LIMITS.instalments.max],
      ["perInstalment", LIMITS.perInstalment.min, LIMITS.perInstalment.max],
      ["daysBetween", LIMITS.daysBetween.min, LIMITS.daysBetween.max],
      ["firstDueDate", LIMITS.firstDueDate.min, LIMITS.firstDueDate.max],
      ["lateFee", LIMITS.lateFee.min, LIMITS.lateFee.max],
    ] as const;

    for (const [field, min, max] of limits) {
      for (const value of new Set([min, min + 1, max - 1, max])) {
        form.fill(VALID_TERMS);
        edit(container, field, value);
        expect(form.value(), `${field} at ${value}`).not.toBeNull();
      }
      for (const value of [min - 1, max + 1]) {
        form.fill(VALID_TERMS);
        edit(container, field, value);
        expect(form.value(), `${field} at invalid ${value}`).toBeNull();
        expect(form.errors()[field]).toBeDefined();
      }
    }
    form.destroy();
  });

  it("counts normalized UTF-8 bytes for Thai names and enforces the 30-byte limit", () => {
    const { container, form } = mount();
    form.fill(VALID_TERMS);

    edit(container, "lenderName", "ก".repeat(10));
    expect(form.value()?.lenderName).toBe("ก".repeat(10));
    expect(container.querySelector(`#${inputFor(container, "lenderName").id}-counter`)?.textContent).toBe("30/30");

    edit(container, "lenderName", "ก".repeat(11));
    expect(form.value()).toBeNull();
    expect(form.errors().lenderName?.en).toContain("30 UTF-8 bytes");

    edit(container, "lenderName", "e\u0301");
    expect(form.value()?.lenderName).toBe("é");
    expect(container.querySelector(`#${inputFor(container, "lenderName").id}-counter`)?.textContent).toBe("2/30");
    edit(container, "borrowerName", "   ");
    expect(form.value()).toBeNull();
    expect(form.errors().borrowerName?.en).toBe("Enter a name.");
    form.destroy();
  });

  it("fires onChange with null and field errors until all edited fields are valid", () => {
    const onChange = vi.fn();
    const { container, form } = mount({ onChange });
    form.fill(VALID_TERMS);
    expect(onChange).toHaveBeenLastCalledWith(VALID_TERMS, {});

    edit(container, "amount", "1.5");
    expect(onChange).toHaveBeenLastCalledWith(null, expect.objectContaining({
      amount: { en: "Enter a whole number.", th: "กรุณากรอกจำนวนเต็ม" },
    }));

    edit(container, "amount", "5,000");
    expect(form.value()).toBeNull();
    expect(form.errors().amount?.en).toBe("Enter a whole number.");

    edit(container, "amount", "5000");
    expect(form.value()).toEqual(VALID_TERMS);
    expect(onChange).toHaveBeenLastCalledWith(VALID_TERMS, {});
    form.destroy();
  });

  it("fills partial values without replacing other fields and clears unsure notes per edit", () => {
    const { container, form } = mount();
    form.fill(VALID_TERMS);
    form.fill({ lenderName: "New lender", amount: 6_000 }, ["lenderName", "amount"]);

    expect(form.value()).toEqual({ ...VALID_TERMS, lenderName: "New lender", amount: 6_000 });
    const lenderNote = container.querySelector<HTMLElement>('[data-field="lenderName"] .terms-form__unsure');
    const amountNote = container.querySelector<HTMLElement>('[data-field="amount"] .terms-form__unsure');
    const borrowerNote = container.querySelector<HTMLElement>('[data-field="borrowerName"] .terms-form__unsure');
    expect(lenderNote?.hidden).toBe(false);
    expect(amountNote?.hidden).toBe(false);
    expect(borrowerNote?.hidden).toBe(true);

    edit(container, "lenderName", "Checked lender");
    expect(lenderNote?.hidden).toBe(true);
    expect(amountNote?.hidden).toBe(false);
    form.destroy();
  });

  it("disables and restores controls, focuses an input, and destroys its DOM", () => {
    const onSubmit = vi.fn();
    const { container, form, element } = mount({ onSubmit });
    form.fill(VALID_TERMS);
    form.setDisabled(true);
    expect(inputFor(container, "amount").disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(true);
    element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(onSubmit).not.toHaveBeenCalled();

    form.setDisabled(false);
    expect(inputFor(container, "amount").disabled).toBe(false);
    form.focus();
    expect(document.activeElement).toBe(inputFor(container, "lenderName"));
    form.destroy();
    expect(container.querySelector(".terms-form")).toBeNull();
  });
});
