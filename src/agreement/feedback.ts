/**
 * Read-aloud, vibration, sound effects and screen wake lock.
 * Owner: dev-1 (D5). Sound effects stay below 1.5 kHz and quiet, and never
 * play while this phone is sending.
 */
import type { Bilingual, Lang } from "./types";

export type FeedbackEvent = "received" | "signed" | "agreed" | "error";

export interface SpeakResult {
  ok: boolean;
  /** Why it couldn't speak, e.g. no Thai voice on this phone. */
  problem?: Bilingual;
}

const NO_SPEECH: Bilingual = {
  th: "อุปกรณ์นี้ไม่รองรับการอ่านออกเสียง",
  en: "Speech is not supported on this device.",
};
const NO_THAI_VOICE: Bilingual = {
  th: "ไม่พบเสียงภาษาไทยในอุปกรณ์นี้",
  en: "No Thai voice is available on this device.",
};
const SPEECH_FAILED: Bilingual = {
  th: "อ่านออกเสียงไม่สำเร็จ",
  en: "Speech could not be played.",
};

/** Reads text aloud with a voice for `lang`. Call only from a tap handler (iPhone requires it). */
export function speak(text: string, lang: Lang): Promise<SpeakResult> {
  const speech = typeof window === "undefined" ? undefined : (window as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
  if (!speech || typeof SpeechSynthesisUtterance === "undefined") return Promise.resolve({ ok: false, problem: NO_SPEECH });

  return new Promise((resolve) => {
    let settled = false;
    let waitingTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: SpeakResult) => {
      if (settled) return;
      settled = true;
      if (waitingTimer !== undefined) clearTimeout(waitingTimer);
      speech.removeEventListener?.("voiceschanged", onVoicesChanged);
      resolve(result);
    };
    const onVoicesChanged = () => {
      if (speech.getVoices().length) start();
    };
    const start = () => {
      const voices = speech.getVoices();
      const voice = lang === "th" ? voices.find((candidate) => candidate.lang.toLowerCase().startsWith("th")) : undefined;
      if (lang === "th" && !voice) {
        finish({ ok: false, problem: NO_THAI_VOICE });
        return;
      }
      try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang === "th" ? "th-TH" : "en-US";
        if (voice) utterance.voice = voice;
        utterance.onend = () => finish({ ok: true });
        utterance.onerror = () => finish({ ok: false, problem: SPEECH_FAILED });
        speech.speak(utterance);
      } catch {
        finish({ ok: false, problem: SPEECH_FAILED });
      }
    };

    try {
      const voices = speech.getVoices();
      if (voices.length) start();
      else {
        speech.addEventListener?.("voiceschanged", onVoicesChanged, { once: true });
        // Some browsers never dispatch voiceschanged; finish with a useful result.
        waitingTimer = setTimeout(() => finish({ ok: false, problem: lang === "th" ? NO_THAI_VOICE : SPEECH_FAILED }), 1_500);
      }
    } catch {
      finish({ ok: false, problem: SPEECH_FAILED });
    }
  });
}

export function stopSpeaking(): void {
  try {
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
  } catch {
    // Speech APIs can be present but unavailable in an embedded browser.
  }
}

/** Vibration pattern for an event; does nothing where unsupported (e.g. iPhone). */
export function vibrate(event: FeedbackEvent): void {
  const patterns: Record<FeedbackEvent, number | number[]> = {
    received: 35,
    signed: [30, 45, 30],
    agreed: [25, 35, 25, 35, 60],
    error: [90, 55, 90],
  };
  try {
    if (typeof navigator !== "undefined") navigator.vibrate?.(patterns[event]);
  } catch {
    // Vibration is an optional enhancement and may be denied by the browser.
  }
}

let audioContext: AudioContext | null = null;
let audioContextConstructor: typeof AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  const AudioContextClass = typeof window === "undefined" ? undefined : window.AudioContext;
  if (!AudioContextClass) return null;
  if (!audioContext || audioContextConstructor !== AudioContextClass) {
    audioContext = new AudioContextClass();
    audioContextConstructor = AudioContextClass;
  }
  return audioContext;
}

/** Short, quiet Web Audio effect for an event. */
export function playSound(event: FeedbackEvent): void {
  const frequencies: Record<FeedbackEvent, number[]> = {
    received: [660],
    signed: [520, 780],
    agreed: [440, 660, 880],
    error: [330, 260],
  };
  try {
    const context = getAudioContext();
    if (!context) return;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    let startAt = context.currentTime;
    for (const frequency of frequencies[event]) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const endAt = startAt + 0.075;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.035, startAt + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startAt);
      oscillator.stop(endAt);
      startAt = endAt + 0.025;
    }
  } catch {
    // Missing or restricted audio support must not interrupt the agreement flow.
  }
}

const CELEBRATION_NOTES = [440, 554, 659, 880, 1_175] as const;
const CELEBRATION_NOTE_SECONDS = 0.18;
const CELEBRATION_GAP_SECONDS = 0.035;
const CELEBRATION_DURATION_MS = Math.round(
  (CELEBRATION_NOTES.length * CELEBRATION_NOTE_SECONDS + (CELEBRATION_NOTES.length - 1) * CELEBRATION_GAP_SECONDS) * 1_000,
);

type AudioSessionApi = { type: string };
let celebrationSession: AudioSessionApi | null = null;
let celebrationOriginalSessionType: string | null = null;
let sessionRestoreTimer: ReturnType<typeof setTimeout> | undefined;
let hapticSwitch: HTMLInputElement | null = null;
let hapticLabel: HTMLLabelElement | null = null;

function currentAudioSession(): AudioSessionApi | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { audioSession?: AudioSessionApi }).audioSession;
}

function startPlaybackSession(): void {
  const session = currentAudioSession();
  if (!session) return;
  try {
    if (celebrationSession !== session) {
      celebrationSession = session;
      celebrationOriginalSessionType = session.type;
    }
    session.type = "playback";
    if (sessionRestoreTimer !== undefined) clearTimeout(sessionRestoreTimer);
    sessionRestoreTimer = setTimeout(() => {
      try {
        if (celebrationSession && celebrationOriginalSessionType !== null) {
          celebrationSession.type = celebrationOriginalSessionType;
        }
      } catch {
        // The browser may expose a read-only or restricted audio session.
      }
      celebrationSession = null;
      celebrationOriginalSessionType = null;
      sessionRestoreTimer = undefined;
    }, CELEBRATION_DURATION_MS + 100);
  } catch {
    celebrationSession = null;
    celebrationOriginalSessionType = null;
  }
}

/** Attempts the native switch haptic used by recent iPhone Safari versions. */
export function hapticTap(): void {
  try {
    if (typeof document === "undefined" || !document.body) return;
    if (!hapticSwitch || !hapticLabel?.isConnected) {
      hapticLabel = document.createElement("label");
      hapticLabel.setAttribute("aria-hidden", "true");
      hapticLabel.style.position = "fixed";
      hapticLabel.style.left = "-100vw";
      hapticLabel.style.width = "1px";
      hapticLabel.style.height = "1px";
      hapticLabel.style.opacity = "0";
      hapticSwitch = document.createElement("input");
      hapticSwitch.type = "checkbox";
      hapticSwitch.setAttribute("switch", "");
      hapticSwitch.setAttribute("aria-hidden", "true");
      hapticSwitch.tabIndex = -1;
      hapticLabel.append(hapticSwitch);
      document.body.append(hapticLabel);
    }
    hapticLabel.click();
  } catch {
    // This is a best-effort iPhone enhancement; the visible confirmation is separate.
  }
}

/** A rising success chime and stronger optional haptic feedback. */
export function celebrate(): void {
  try {
    navigator.vibrate?.([90, 60, 140, 60, 220]);
  } catch {
    // Haptics are optional.
  }
  hapticTap();
  startPlaybackSession();

  try {
    const context = getAudioContext();
    if (!context) return;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    let startAt = context.currentTime;
    for (const frequency of CELEBRATION_NOTES) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const endAt = startAt + CELEBRATION_NOTE_SECONDS;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.06, startAt + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startAt);
      oscillator.stop(endAt);
      startAt = endAt + CELEBRATION_GAP_SECONDS;
    }
  } catch {
    // Sound may be unavailable; the agreement flow must still complete.
  }
}

/** Keeps the screen on while a handshake runs. Resolves to a function that releases it. */
export function keepScreenOn(): Promise<() => void> {
  const wakeLock = typeof navigator === "undefined"
    ? undefined
    : (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLockSentinel> } }).wakeLock;
  if (!wakeLock || typeof document === "undefined") return Promise.resolve(() => {});

  let released = false;
  let sentinel: WakeLockSentinel | null = null;
  const acquire = async () => {
    if (released || document.visibilityState !== "visible" || sentinel) return;
    try {
      sentinel = await wakeLock.request("screen");
      sentinel.addEventListener("release", () => { sentinel = null; });
    } catch {
      sentinel = null;
    }
  };
  const onVisibilityChange = () => { void acquire(); };
  document.addEventListener("visibilitychange", onVisibilityChange);

  return acquire().then(() => () => {
    if (released) return;
    released = true;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    const active = sentinel;
    sentinel = null;
    if (active) void active.release().catch(() => undefined);
  });
}
