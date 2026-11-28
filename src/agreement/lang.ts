/**
 * The app's display language. People choose Thai or English once (the
 * first screen asks), and every screen shows that language only. The choice is
 * kept on this phone. Owner: lead.
 *
 * Modules show text with `tr({ th, en })`. Screens that stay open while the
 * language can change subscribe with `onLangChange`.
 *
 * The signed agreement itself doesn't depend on the language: both phones can
 * use different languages and still agree on the same record.
 */
import type { Bilingual, Lang } from "./types";

const STORAGE_KEY = "chirp.lang";
const EVENT = "chirp:lang";

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** True once the person has picked a language on this phone. */
export function hasChosenLang(): boolean {
  const stored = storage()?.getItem(STORAGE_KEY);
  return stored === "th" || stored === "en";
}

/** The chosen language; Thai until someone chooses. */
export function getLang(): Lang {
  return storage()?.getItem(STORAGE_KEY) === "en" ? "en" : "th";
}

/** Saves the choice, updates <html lang>, and tells listening screens. */
export function setLang(lang: Lang): void {
  try {
    storage()?.setItem(STORAGE_KEY, lang);
  } catch {
    /* Not remembered on this phone; still applies now. */
  }
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  globalThis.dispatchEvent?.(new CustomEvent(EVENT, { detail: lang }));
}

/** Calls `listener` whenever the language changes. Returns an unsubscribe function. */
export function onLangChange(listener: (lang: Lang) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<Lang>).detail);
  globalThis.addEventListener?.(EVENT, handler);
  return () => globalThis.removeEventListener?.(EVENT, handler);
}

/** The text in the chosen language. */
export function tr(text: Bilingual): string {
  return text[getLang()];
}
