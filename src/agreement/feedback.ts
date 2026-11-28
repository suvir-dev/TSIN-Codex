/**
 * Read-aloud, vibration, sound effects and screen wake lock.
 * Owner: dev-1 (D5). Sound effects stay below 1.5 kHz and quiet, and never
 * play while this phone is sending.
 */
import { notImplemented } from "./not-implemented";
import type { Bilingual, Lang } from "./types";

export type FeedbackEvent = "received" | "signed" | "agreed" | "error";

export interface SpeakResult {
  ok: boolean;
  /** Why it couldn't speak, e.g. no Thai voice on this phone. */
  problem?: Bilingual;
}

/** Reads text aloud with a voice for `lang`. Call only from a tap handler (iPhone requires it). */
export function speak(text: string, lang: Lang): Promise<SpeakResult> {
  throw notImplemented("speak", text, lang);
}

export function stopSpeaking(): void {
  throw notImplemented("stopSpeaking");
}

/** Vibration pattern for an event; does nothing where unsupported (e.g. iPhone). */
export function vibrate(event: FeedbackEvent): void {
  throw notImplemented("vibrate", event);
}

/** Short, quiet Web Audio effect for an event. */
export function playSound(event: FeedbackEvent): void {
  throw notImplemented("playSound", event);
}

/** Keeps the screen on while a handshake runs. Resolves to a function that releases it. */
export function keepScreenOn(): Promise<() => void> {
  throw notImplemented("keepScreenOn");
}
