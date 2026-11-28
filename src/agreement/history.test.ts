// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeTerms } from "./record";
import { generateKeyPair, signTerms } from "./crypto";
import { dayFromIsoDate } from "./types";
import type { SignedAgreement, Terms } from "./types";
import { deleteAgreement, listAgreements, mountHistory, saveAgreement } from "./history";

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalConfirm = Object.getOwnPropertyDescriptor(window, "confirm");

function makeAgreement(idByte: number, createdAt = 1_798_000_000): SignedAgreement {
  const terms: Terms = {
    agreementId: new Uint8Array(8).fill(idByte),
    createdAt,
    lenderName: "Somchai",
    borrowerName: "Mali",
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

describe("mountHistory", () => {
  it("opens the selected agreement through onOpen", () => {
    const agreement = makeAgreement(3);
    const entry = saveAgreement(agreement, "borrower");
    const container = document.createElement("div");
    document.body.append(container);
    const onOpen = vi.fn();
    const history = mountHistory(container, { onOpen });

    expect(container.textContent).toContain("Somchai → Mali");
    expect(container.textContent).toContain("Borrower");
    container.querySelector("button")!.click();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen.mock.calls[0][0].terms.lenderName).toBe(agreement.terms.lenderName);
    expect(onOpen.mock.calls[0][1]).toEqual(entry);

    history.destroy();
    container.remove();
  });

  it("exports a selected record and requires confirmation before deleting", () => {
    const entry = saveAgreement(makeAgreement(4), "lender");
    const container = document.createElement("div");
    document.body.append(container);
    const history = mountHistory(container, { onOpen: vi.fn() });
    const createObjectURL = vi.fn(() => "blob:history-record");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const confirm = vi.fn(() => false);
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });

    container.querySelectorAll("button")[1].click();
    expect(createObjectURL).toHaveBeenCalledOnce();
    container.querySelectorAll("button")[2].click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(listAgreements()).toHaveLength(1);

    confirm.mockReturnValue(true);
    container.querySelectorAll("button")[2].click();
    expect(listAgreements()).toEqual([]);
    expect(container.textContent).toContain("No saved agreements");
    expect(entry.id).toBe("0404040404040404");
    history.destroy();
    container.remove();
  });
});
