// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeTerms } from "./record";
import { generateKeyPair, signTerms } from "./crypto";
import { dayFromIsoDate } from "./types";
import type { SignedAgreement, Terms } from "./types";
import { deleteAgreement, filterHistoryCards, historyCardInfo, listAgreements, mountHistory, saveAgreement } from "./history";
import { setLang } from "./lang";

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalConfirm = Object.getOwnPropertyDescriptor(window, "confirm");

function makeAgreement(idByte: number, createdAt = 1_798_000_000, names = ["Somchai", "Mali"]): SignedAgreement {
  const terms: Terms = {
    agreementId: new Uint8Array(8).fill(idByte),
    createdAt,
    lenderName: names[0],
    borrowerName: names[1],
    amount: 1_000 + idByte,
    instalments: 2,
    perInstalment: 550,
    daysBetween: 30,
    firstDueDate: dayFromIsoDate("2026-12-15")!,
    lateFee: 0,
  };
  const termsBytes = encodeTerms(terms);
  const borrower = generateKeyPair();
  const lender = generateKeyPair();
  return {
    terms,
    termsBytes,
    borrowerKey: borrower.publicKey,
    borrowerSignature: signTerms("borrower", termsBytes, borrower).signature,
    lenderKey: lender.publicKey,
    lenderSignature: signTerms("lender", termsBytes, lender, borrower.publicKey).signature,
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

afterEach(() => {
  setLang("th");
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  else Reflect.deleteProperty(URL, "createObjectURL");
  if (originalConfirm) Object.defineProperty(window, "confirm", originalConfirm);
  else Reflect.deleteProperty(window, "confirm");
});

describe("agreement history storage", () => {
  it("saves records and replaces an existing agreement ID", () => {
    const agreement = makeAgreement(1);
    vi.setSystemTime(new Date("2026-11-28T12:00:00Z"));
    const first = saveAgreement(agreement, "lender");
    vi.setSystemTime(new Date("2026-11-28T12:05:00Z"));
    const replacement = saveAgreement(agreement, "borrower");

    expect(first.id).toBe("0101010101010101");
    expect(replacement.role).toBe("borrower");
    expect(replacement.savedAt).toBe(new Date("2026-11-28T12:05:00Z").getTime());
    expect(listAgreements()).toEqual([replacement]);
  });

  it("lists newest first and deletes one record", () => {
    vi.setSystemTime(new Date("2026-11-28T12:00:00Z"));
    const older = saveAgreement(makeAgreement(1), "lender");
    vi.setSystemTime(new Date("2026-11-28T12:01:00Z"));
    const newer = saveAgreement(makeAgreement(2), "borrower");
    expect(listAgreements().map(({ id }) => id)).toEqual([newer.id, older.id]);

    deleteAgreement(older.id);
    expect(listAgreements()).toEqual([newer]);
  });

  it("ignores malformed JSON, invalid entries, and records with bad signatures", () => {
    localStorage.setItem("chirp.history.v1", "{");
    expect(listAgreements()).toEqual([]);
    localStorage.setItem("chirp.history.v1", JSON.stringify([
      { id: "not-an-id", role: "lender", savedAt: 1, record: "CHIRP1:abc" },
      { id: "0101010101010101", role: "lender", savedAt: 1, record: "CHIRP1:abc" },
    ]));
    expect(listAgreements()).toEqual([]);
  });
});

describe("agreement history card helpers", () => {
  it("shows the next scheduled payment and counts from today's date", () => {
    const agreement = makeAgreement(7);
    const terms = agreement.terms;
    const termsWithTenPayments = { ...terms, instalments: 10 };
    const today = terms.firstDueDate + terms.daysBetween * 2;
    expect(historyCardInfo(termsWithTenPayments, "lender", today)).toEqual({
      direction: { th: "ให้ยืม", en: "You lent" },
      counterparty: "Mali",
      amount: 1_007,
      nextAmount: 550,
      nextDueDay: terms.firstDueDate + terms.daysBetween * 2,
      paymentNumber: 3,
      paymentCount: 10,
    });
    const beforeFirst = historyCardInfo(terms, "borrower", terms.firstDueDate - 1);
    expect(beforeFirst.direction.en).toBe("You borrowed");
    expect(beforeFirst.counterparty).toBe("Somchai");
    expect(beforeFirst.paymentNumber).toBe(1);
    const afterSchedule = historyCardInfo(terms, "borrower", terms.firstDueDate + terms.daysBetween * 3);
    expect(afterSchedule.paymentNumber).toBe(2);
    expect(afterSchedule.nextDueDay).toBe(terms.firstDueDate + terms.daysBetween);
  });

  it("filters by either person's name and lent or borrowed role", () => {
    const lenderEntry = saveAgreement(makeAgreement(8, undefined, ["Nok", "Ploy"]), "lender");
    const borrowerEntry = saveAgreement(makeAgreement(9, undefined, ["Lek", "Niran"]), "borrower");
    const cards = [lenderEntry, borrowerEntry].map((entry) => {
      const agreement = makeAgreement(Number.parseInt(entry.id.slice(0, 2), 16), undefined,
        entry.role === "lender" ? ["Nok", "Ploy"] : ["Lek", "Niran"]);
      return { entry, agreement, info: historyCardInfo(agreement.terms, entry.role, 0) };
    });
    expect(filterHistoryCards(cards, "nIrAn", "all").map(({ entry }) => entry.id)).toEqual([borrowerEntry.id]);
    expect(filterHistoryCards(cards, "", "lender").map(({ entry }) => entry.id)).toEqual([lenderEntry.id]);
    expect(filterHistoryCards(cards, "lek", "borrower")).toHaveLength(1);
    expect(filterHistoryCards(cards, "lek", "lender")).toHaveLength(0);
  });
});

describe("mountHistory", () => {
  it("shows only the selected language", () => {
    const container = document.createElement("div");
    document.body.append(container);
    setLang("th");
    let history = mountHistory(container, { onOpen: vi.fn() });
    expect(container.textContent).toContain("สัญญาของฉัน");
    expect(container.textContent).not.toContain("My agreements");
    history.destroy();

    setLang("en");
    history = mountHistory(container, { onOpen: vi.fn() });
    expect(container.textContent).toContain("My agreements");
    expect(container.textContent).toContain("No agreements yet");
    expect(container.textContent?.replaceAll("฿", "")).not.toMatch(/[\u0E00-\u0E7F]/);
    history.destroy();
    container.remove();
  });

  it("shows the newest saved agreement first", () => {
    vi.setSystemTime(new Date("2026-11-28T12:00:00Z"));
    saveAgreement(makeAgreement(1), "lender");
    vi.setSystemTime(new Date("2026-11-28T12:01:00Z"));
    saveAgreement(makeAgreement(2, undefined, ["Newest", "Borrower"]), "borrower");
    const container = document.createElement("div");
    const history = mountHistory(container, { onOpen: vi.fn() });
    expect(container.querySelectorAll(".history-card-open")[0].textContent).toContain("Newest");
    history.destroy();
  });

  it("opens the selected agreement through onOpen", () => {
    setLang("en");
    const agreement = makeAgreement(3);
    const entry = saveAgreement(agreement, "borrower");
    const container = document.createElement("div");
    document.body.append(container);
    const onOpen = vi.fn();
    const history = mountHistory(container, { onOpen });

    expect(container.textContent).toContain("You borrowed");
    expect(container.textContent).toContain("Somchai");
    expect(container.textContent).toContain("Payment 1 of 2");
    expect(container.textContent).toContain("฿550");
    container.querySelector<HTMLButtonElement>(".history-card-open")!.click();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen.mock.calls[0][0].terms.lenderName).toBe(agreement.terms.lenderName);
    expect(onOpen.mock.calls[0][1]).toEqual(entry);

    history.destroy();
    container.remove();
  });

  it("searches, filters, exports and confirms deletion in the page", () => {
    setLang("en");
    const entry = saveAgreement(makeAgreement(4), "lender");
    saveAgreement(makeAgreement(5, 1_798_000_001, ["Nok", "Ploy"]), "borrower");
    const container = document.createElement("div");
    document.body.append(container);
    const history = mountHistory(container, { onOpen: vi.fn() });
    const createObjectURL = vi.fn(() => "blob:history-record");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const confirm = vi.fn();
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });

    const search = container.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "ploY";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(container.querySelectorAll(".agreement-history__entry")).toHaveLength(1);
    expect(container.textContent).toContain("Nok");
    container.querySelector<HTMLButtonElement>(".history-filter[aria-pressed='false']")!.click();
    container.querySelectorAll<HTMLButtonElement>(".history-filter")[2].click();
    expect(container.querySelectorAll(".agreement-history__entry")).toHaveLength(1);
    expect(container.textContent).toContain("You borrowed");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    container.querySelectorAll<HTMLButtonElement>(".history-filter")[0].click();

    const lenderCard = [...container.querySelectorAll<HTMLElement>(".agreement-history__entry")]
      .find((card) => card.textContent?.includes("Mali"))!;
    lenderCard.querySelectorAll("button")[1].click();
    expect(createObjectURL).toHaveBeenCalledOnce();
    lenderCard.querySelectorAll("button")[2].click();
    expect(container.textContent).toContain("Delete this record from this phone?");
    expect(confirm).not.toHaveBeenCalled();
    const deleteConfirm = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Delete agreement"));
    deleteConfirm!.click();
    expect(listAgreements()).toHaveLength(1);
    expect(container.textContent).toContain("Nok");
    expect(container.textContent).not.toContain("Delete this record from this phone?");
    expect(entry.id).toBe("0404040404040404");
    history.destroy();
    container.remove();
  });

  it("explains how to create an agreement when the history is empty", () => {
    setLang("en");
    const container = document.createElement("div");
    const history = mountHistory(container, { onOpen: vi.fn() });
    expect(container.textContent).toContain("Start a new agreement");
    history.destroy();
  });
});
