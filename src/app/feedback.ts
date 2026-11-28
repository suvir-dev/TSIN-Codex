/** Turns the receiver's measurements into concrete, actionable messages. */
import type { ReceiverSignal } from "./contracts";

type Undecoded = Extract<ReceiverSignal, { kind: "undecoded" }>;

export interface FeedbackText {
  /** Short line for the receiver card. */
  title: string;
  /** What was measured, what it means, and what to change. */
  detail: string;
  /** "error" for a failed transmission; "info" for sound that wasn't Chirp. */
  tone: "error" | "info";
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const decibels = (db: number) => `${Math.max(0, Math.round(db))} dB`;

/** Bands at or above this start are hard for laptop speakers and mics. */
const HIGH_BAND_HZ = 14_000;

/** Live line while sound is arriving. */
export function describeHearing(snrDb: number, chirpLike: boolean | null, band: string): string {
  const judgement = chirpLike === null
    ? "Checking whether it's Chirp…"
    : chirpLike
      ? "It sounds like Chirp tones. Decoding…"
      : "It doesn't sound like Chirp tones so far.";
  return `Hearing sound on ${band}, ${decibels(snrDb)} above the room's noise. ${judgement}`;
}

/** Explains a sound that didn't become a message. */
export function describeUndecoded(signal: Undecoded, band: string, bandStartHz: number): FeedbackText {
  const { durationMs, snrDb, peakSnrDb, chirpShare, shortestMessageMs } = signal;
  const lowerBand = bandStartHz >= HIGH_BAND_HZ
    ? "switch both laptops to a lower band (around 11–13 kHz holds up much better in a noisy room)"
    : "switch both laptops to a lower band";

  switch (signal.verdict) {
    case "not-chirp":
      return {
        title: "Heard sound, but not Chirp",
        detail: `Heard ${seconds(durationMs)} of sound on ${band}, ${decibels(snrDb)} above the room's noise, but ${chirpShare < 0.05 ? "none" : `only ${Math.round(chirpShare * 100)}%`} of it had Chirp's tones. It was probably talking, music or other noise. If someone was sending, their tones aren't reaching this microphone on this band.`,
        tone: "info",
      };
    case "damaged":
      return durationMs > 0
        ? {
            title: "Heard a damaged message",
            detail: `A complete message arrived (${seconds(durationMs)}, ${decibels(snrDb)} above the room's noise), but some of its bytes were wrong, so it failed its checksum and isn't shown. Ask the sender to send it again. Moving closer or somewhere quieter helps.`,
            tone: "error",
          }
        : {
            title: "Heard a damaged message",
            detail: "The decoder caught a message too faint to measure, and it failed its checksum. Move the laptops closer or turn the sender's volume up.",
            tone: "error",
          };
    case "partial":
      return {
        title: "Caught only part of a message",
        detail: signal.missed === "start"
          ? `Chirp tones were already playing when listening started, so the message's opening was missed (${seconds(durationMs)} heard). Start listening first, then send.`
          : signal.missed === "end"
            ? `Listening stopped while Chirp tones were still arriving (${seconds(durationMs)} heard). Keep listening until the other laptop says its send has finished.`
            : `Heard Chirp tones for only ${seconds(durationMs)}, but even the shortest message takes ${seconds(shortestMessageMs)}, so most of it was missed or interrupted. Start listening before the other laptop sends, and keep both laptops still until it finishes.`,
        tone: "error",
      };
    case "weak":
      return {
        title: "Chirp tones too faint",
        detail: `Heard Chirp tones for ${seconds(durationMs)}, but only ${decibels(snrDb)} above the room's noise (${decibels(peakSnrDb)} at the loudest). Decoding needs about 12 dB. Move the laptops closer, turn the sender's volume up, or ${lowerBand}.`,
        tone: "error",
      };
    case "marginal":
      return {
        title: "Chirp tones only just too faint",
        detail: `Heard Chirp tones for ${seconds(durationMs)} at ${decibels(snrDb)} above the room's noise. That's borderline: about 20 dB decodes reliably. Moving a little closer or turning the sender's volume up a little should get it through.`,
        tone: "error",
      };
    case "garbled":
      return {
        title: "Strong tones that didn't decode",
        detail: `Chirp tones came through clearly (${decibels(snrDb)} above the room's noise, ${seconds(durationMs)}) but didn't decode. With a signal this strong, check that both laptops show "Tones ${band}". Otherwise it's usually heavy echo, the sender's speaker distorting, or the sound being interrupted partway: turn the sender's volume down a notch, point the laptops at each other, and keep the path between them clear.`,
        tone: "error",
      };
  }
}
