// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLang, hasChosenLang, onLangChange, setLang, tr } from "./lang";

beforeEach(() => localStorage.clear());

describe("display language", () => {
  it("defaults to Thai until someone chooses", () => {
    expect(hasChosenLang()).toBe(false);
    expect(getLang()).toBe("th");
    expect(tr({ th: "ตกลง", en: "OK" })).toBe("ตกลง");
  });

  it("remembers the choice, sets <html lang>, and tells listeners", () => {
    const listener = vi.fn();
    const stop = onLangChange(listener);
    setLang("en");
    expect(hasChosenLang()).toBe(true);
    expect(getLang()).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(tr({ th: "ตกลง", en: "OK" })).toBe("OK");
    expect(listener).toHaveBeenCalledWith("en");
    stop();
    setLang("th");
    expect(listener).toHaveBeenCalledOnce();
  });
});
