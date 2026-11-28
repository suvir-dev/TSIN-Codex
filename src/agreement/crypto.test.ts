import { describe, expect, it } from "vitest";
import {
  exportRecord,
  generateKeyPair,
  importRecord,
  keyLabel,
  loadOrCreateKeyPair,
  matchCode,
  newAgreementId,
  signTerms,
  termsHash,
  verifySignedAgreement,
  verifyTermsSignature,
} from "./crypto";
import { decodeTerms, encodeTerms } from "./record";
import { AgreementError, toHex } from "./types";
import type { KeyPair, SignedAgreement, Terms } from "./types";

const sample = (overrides: Partial<Terms> = {}): Terms => ({
  agreementId: Uint8Array.from([9, 8, 7, 6, 5, 4, 3, 2]),
  createdAt: 1_795_000_000,
  amount: 5_000,
  instalments: 3,
  perInstalment: 1_800,
  daysBetween: 30,
  firstDueDate: 20_792,
  lateFee: 100,
  lenderName: "สมชาย ใจดี",
  borrowerName: "Somying",
  ...overrides,
});

class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() { return this.items.size; }
  clear() { this.items.clear(); }
  getItem(key: string) { return this.items.get(key) ?? null; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  removeItem(key: string) { this.items.delete(key); }
  setItem(key: string, value: string) { this.items.set(key, value); }
}

/** A complete, validly signed agreement between two fresh key pairs. */
function signedAgreement(terms = sample(), borrower: KeyPair = generateKeyPair(), lender: KeyPair = generateKeyPair()): SignedAgreement {
  const termsBytes = encodeTerms(terms);
  const borrowerSig = signTerms("borrower", termsBytes, borrower);
  const lenderSig = signTerms("lender", termsBytes, lender, borrower.publicKey);
  return {
    terms: decodeTerms(termsBytes),
    termsBytes,
    borrowerKey: borrower.publicKey,
    borrowerSignature: borrowerSig.signature,
    lenderKey: lender.publicKey,
    lenderSignature: lenderSig.signature,
  };
}

/** The record's bytes, edited, re-wrapped as a CHIRP1 string. */
function editRecord(record: string, edit: (bytes: Uint8Array) => void): string {
  const base64 = record.slice("CHIRP1:".length).replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  edit(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return "CHIRP1:" + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("hash and match code", () => {
  it("hashes with SHA-256 and derives the match code from its first 4 bytes", () => {
    const abc = new TextEncoder().encode("abc");
    expect(toHex(termsHash(abc))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    // 0xba7816bf = 3,128,432,319; mod 1,000,000 = 432,319.
    expect(matchCode(abc)).toBe("432 319");
  });

  it("zero-pads the match code to six digits", () => {
    for (let i = 0; i < 300; i += 1) expect(matchCode(Uint8Array.of(i & 0xff, i >> 8))).toMatch(/^\d{3} \d{3}$/);
  });

  it("makes random 8-byte agreement IDs", () => {
    const a = newAgreementId();
    expect(a.length).toBe(8);
    expect(toHex(a)).not.toBe(toHex(newAgreementId()));
  });
});

describe("keys", () => {
  it("creates a key pair on first use and keeps it", () => {
    const storage = new MemoryStorage();
    const first = loadOrCreateKeyPair(storage);
    expect(first.secretKey.length).toBe(32);
    expect(first.publicKey.length).toBe(32);
    expect(storage.getItem("chirp.key.v1")).toMatch(/^[0-9a-f]{64}$/);
    expect(loadOrCreateKeyPair(storage)).toEqual(first);
  });

  it("replaces a corrupt stored key, and works without storage", () => {
    const storage = new MemoryStorage();
    storage.setItem("chirp.key.v1", "not a key");
    expect(loadOrCreateKeyPair(storage).publicKey.length).toBe(32);
    expect(storage.getItem("chirp.key.v1")).toMatch(/^[0-9a-f]{64}$/);
    const broken = new MemoryStorage();
    broken.getItem = () => { throw new Error("blocked"); };
    broken.setItem = () => { throw new Error("blocked"); };
    expect(loadOrCreateKeyPair(broken).publicKey.length).toBe(32);
  });

  it("labels a key by its first 4 bytes", () => {
    expect(keyLabel(Uint8Array.from([0xab, 0x12, 0xcd, 0x34, 0xff, 0xff]))).toBe("ab12 cd34");
  });
});

describe("signatures", () => {
  const borrower = generateKeyPair();
  const lender = generateKeyPair();
  const termsBytes = encodeTerms(sample());
  const borrowerSig = signTerms("borrower", termsBytes, borrower);
  const lenderSig = signTerms("lender", termsBytes, lender, borrower.publicKey);

  it("verifies the borrower's and the lender's signatures", () => {
    expect(borrowerSig.hashPrefix).toEqual(termsHash(termsBytes).subarray(0, 16));
    expect(borrowerSig.publicKey).toEqual(borrower.publicKey);
    expect(verifyTermsSignature(borrowerSig, termsBytes)).toBe(true);
    expect(verifyTermsSignature(lenderSig, termsBytes, borrower.publicKey)).toBe(true);
  });

  it("fails for tampered terms", () => {
    const tampered = encodeTerms(sample({ amount: 5_001 }));
    expect(verifyTermsSignature(borrowerSig, tampered)).toBe(false);
    // Even with the original fingerprint copied over, the signature itself fails.
    expect(verifyTermsSignature({ ...borrowerSig, hashPrefix: termsHash(tampered).slice(0, 16) }, tampered)).toBe(false);
  });

  it("fails for the wrong key", () => {
    expect(verifyTermsSignature({ ...borrowerSig, publicKey: lender.publicKey }, termsBytes)).toBe(false);
    expect(verifyTermsSignature({ ...lenderSig, publicKey: borrower.publicKey }, termsBytes, borrower.publicKey)).toBe(false);
  });

  it("fails when roles are swapped", () => {
    expect(verifyTermsSignature({ ...borrowerSig, role: "lender" }, termsBytes, borrower.publicKey)).toBe(false);
    expect(verifyTermsSignature({ ...lenderSig, role: "borrower" }, termsBytes)).toBe(false);
  });

  it("binds the lender's signature to the borrower's key", () => {
    const someoneElse = generateKeyPair();
    expect(verifyTermsSignature(lenderSig, termsBytes, someoneElse.publicKey)).toBe(false);
    expect(verifyTermsSignature(lenderSig, termsBytes)).toBe(false);
    expect(() => signTerms("lender", termsBytes, lender)).toThrow(AgreementError);
  });

  it("rejects malformed signature fields without throwing", () => {
    expect(verifyTermsSignature({ ...borrowerSig, signature: new Uint8Array(64) }, termsBytes)).toBe(false);
    expect(verifyTermsSignature({ ...borrowerSig, publicKey: new Uint8Array(32).fill(0xff) }, termsBytes)).toBe(false);
  });
});

describe("signed records", () => {
  it("exports as CHIRP1 base64url and imports back", () => {
    const agreement = signedAgreement();
    const record = exportRecord(agreement);
    expect(record).toMatch(/^CHIRP1:[A-Za-z0-9_-]+$/);
    expect(importRecord(record)).toEqual(agreement);
    expect(importRecord(`  ${record}\n`)).toEqual(agreement);
  });

  it("verifies a good record, including Thai and 30-byte names", () => {
    for (const terms of [sample(), sample({ lenderName: "ก".repeat(10), borrowerName: "b".repeat(30) })]) {
      const agreement = signedAgreement(terms);
      const result = verifySignedAgreement(exportRecord(agreement));
      expect(result).toEqual({ ok: true, agreement, matchCode: matchCode(agreement.termsBytes) });
      expect(verifySignedAgreement(agreement).ok).toBe(true);
    }
  });

  it("fails a record whose terms were changed", () => {
    const record = exportRecord(signedAgreement());
    const changed = editRecord(record, (bytes) => {
      bytes[17] += 1; // amount lent, low byte
    });
    expect(verifySignedAgreement(changed)).toMatchObject({ ok: false, code: "borrower-signature" });
  });

  it("fails a record whose lender signature was swapped or damaged", () => {
    const agreement = signedAgreement();
    const other = signedAgreement(sample({ amount: 9_999 }), generateKeyPair(), generateKeyPair());
    expect(verifySignedAgreement({ ...agreement, lenderSignature: other.lenderSignature })).toMatchObject({ ok: false, code: "lender-signature" });
    // The borrower's key is part of what the lender signed.
    expect(verifySignedAgreement({ ...agreement, borrowerKey: other.borrowerKey, borrowerSignature: other.borrowerSignature }).ok).toBe(false);
    // Swapping who is lender and who is borrower fails too.
    const swapped = { ...agreement, borrowerKey: agreement.lenderKey, borrowerSignature: agreement.lenderSignature, lenderKey: agreement.borrowerKey, lenderSignature: agreement.borrowerSignature };
    expect(verifySignedAgreement(swapped).ok).toBe(false);
  });

  it("rejects one phone signing as both people", () => {
    const keys = generateKeyPair();
    expect(verifySignedAgreement(signedAgreement(sample(), keys, keys))).toMatchObject({ ok: false, code: "same-key" });
  });

  it("trusts the signed bytes, not a separately supplied terms object", () => {
    const agreement = signedAgreement();
    const result = verifySignedAgreement({ ...agreement, terms: { ...agreement.terms, amount: 1 } });
    expect(result.ok && result.agreement.terms.amount).toBe(5_000);
  });

  it("explains malformed records in both languages, and never throws", () => {
    const record = exportRecord(signedAgreement());
    for (const bad of ["", "hello", "CHIRP1:", "CHIRP1:!!!!", "CHIRP2:" + record.slice(7), record.slice(0, -5), record + "AAAA", "CHIRP1:A"]) {
      const result = verifySignedAgreement(bad);
      expect(result).toMatchObject({ ok: false, code: "malformed" });
      if (!result.ok) {
        expect(result.en.length).toBeGreaterThan(10);
        expect(result.th.length).toBeGreaterThan(5);
      }
    }
  });
});
