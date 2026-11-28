// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { celebrate, hapticTap, keepScreenOn, playSound, speak, stopSpeaking, vibrate } from "./feedback";

const originalSpeech = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
const originalWakeLock = Object.getOwnPropertyDescriptor(navigator, "wakeLock");
const originalAudioContext = Object.getOwnPropertyDescriptor(window, "AudioContext");
const originalVibrate = Object.getOwnPropertyDescriptor(navigator, "vibrate");
const originalAudioSession = Object.getOwnPropertyDescriptor(navigator, "audioSession");

function setProperty(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, { configurable: true, value });
}

afterEach(() => {
  vi.useRealTimers();
  for (const [target, key, descriptor] of [
    [window, "speechSynthesis", originalSpeech],
    [navigator, "wakeLock", originalWakeLock],
    [window, "AudioContext", originalAudioContext],
    [navigator, "vibrate", originalVibrate],
    [navigator, "audioSession", originalAudioSession],
  ] as const) {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  }
  vi.unstubAllGlobals();
});

describe("speech feedback", () => {
  it("reports missing speech support without throwing", async () => {
    setProperty(window, "speechSynthesis", undefined);
    const result = await speak("hello", "en");
    expect(result.ok).toBe(false);
    expect(result.problem?.en).toMatch(/not supported/i);
  });

  it("selects a Thai voice and resolves when speech ends", async () => {
    const voice = { lang: "th-TH", name: "Thai" } as SpeechSynthesisVoice;
    class Utterance {
      lang = "";
      voice: SpeechSynthesisVoice | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(readonly text: string) {}
    }
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    let spoken: InstanceType<typeof Utterance> | undefined;
    const speech = {
      getVoices: () => [voice],
      speak: vi.fn((utterance: InstanceType<typeof Utterance>) => { spoken = utterance; }),
      cancel: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    setProperty(window, "speechSynthesis", speech);

    const resultPromise = speak("สวัสดี", "th");
    expect(spoken?.voice).toBe(voice);
    expect(spoken?.lang).toBe("th-TH");
    spoken?.onend?.();
    expect(await resultPromise).toEqual({ ok: true });
    stopSpeaking();
    expect(speech.cancel).toHaveBeenCalledOnce();
  });

  it("waits for voiceschanged and reports when no Thai voice exists", async () => {
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    let voicesChanged: (() => void) | undefined;
    const speech = {
      getVoices: () => [] as SpeechSynthesisVoice[],
      speak: vi.fn(),
      cancel: vi.fn(),
      addEventListener: vi.fn((_type: string, listener: () => void) => { voicesChanged = listener; }),
      removeEventListener: vi.fn(),
    };
    setProperty(window, "speechSynthesis", speech);
    const resultPromise = speak("สวัสดี", "th");
    expect(speech.speak).not.toHaveBeenCalled();
    voicesChanged?.();
    const result = await resultPromise;
    expect(result.ok).toBe(false);
    expect(result.problem?.th).toMatch(/ภาษาไทย/);
  });
});

describe("device feedback", () => {
  it("plays a rising roughly one-second chime and uses a stronger success vibration", () => {
    const frequencies: number[] = [];
    const starts: number[] = [];
    const stops: number[] = [];
    class FakeAudioContext {
      currentTime = 0;
      state = "running";
      destination = {};
      createOscillator() {
        return {
          type: "",
          frequency: { setValueAtTime: (frequency: number) => frequencies.push(frequency) },
          connect: vi.fn(),
          start: (time: number) => starts.push(time),
          stop: (time: number) => stops.push(time),
        };
      }
      createGain() {
        return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() };
      }
    }
    const vibrateMock = vi.fn(() => true);
    setProperty(window, "AudioContext", FakeAudioContext);
    setProperty(navigator, "vibrate", vibrateMock);

    celebrate();
    expect(frequencies).toEqual([440, 554, 659, 880, 1_175]);
    expect(frequencies.every((frequency) => frequency < 1_500)).toBe(true);
    [0, 0.215, 0.43, 0.645, 0.86].forEach((time, index) => expect(starts[index]).toBeCloseTo(time));
    expect(stops.at(-1)).toBeCloseTo(1.04);
    expect(vibrateMock).toHaveBeenCalledWith([90, 60, 140, 60, 220]);
  });

  it("temporarily switches audioSession to playback and restores its former type", () => {
    vi.useFakeTimers();
    const audioSession = { type: "auto" };
    let sessionTypeDuringChime = "";
    class FakeAudioContext {
      currentTime = 0;
      state = "running";
      destination = {};
      createOscillator() {
        sessionTypeDuringChime = audioSession.type;
        return {
          type: "",
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
      }
      createGain() {
        return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() };
      }
    }
    setProperty(navigator, "audioSession", audioSession);
    setProperty(window, "AudioContext", FakeAudioContext);

    celebrate();
    expect(sessionTypeDuringChime).toBe("playback");
    expect(audioSession.type).toBe("playback");
    vi.advanceTimersByTime(2_000);
    expect(audioSession.type).toBe("auto");
  });

  it("clicks the hidden switch label for the optional iPhone haptic", () => {
    hapticTap();
    const input = document.querySelector<HTMLInputElement>('input[type="checkbox"][switch]');
    expect(input).not.toBeNull();
    expect(input?.getAttribute("aria-hidden")).toBe("true");
    expect(input?.tabIndex).toBe(-1);
    const label = input!.closest("label")!;
    expect(label.isConnected).toBe(true);
    expect(label.style.display).not.toBe("none");
    expect(label.style.pointerEvents).not.toBe("none");
    const wasChecked = input!.checked;
    const labelClick = vi.spyOn(label, "click");
    hapticTap();
    expect(labelClick).toHaveBeenCalledOnce();
    expect(input!.checked).toBe(!wasChecked);
  });

  it("keeps working when sound, haptics and audioSession are unavailable", () => {
    setProperty(window, "AudioContext", undefined);
    setProperty(navigator, "vibrate", undefined);
    setProperty(navigator, "audioSession", undefined);
    expect(() => celebrate()).not.toThrow();
  });

  it("uses a distinct vibration pattern per event and tolerates missing support", () => {
    const vibrateMock = vi.fn((..._args: unknown[]) => true);
    setProperty(navigator, "vibrate", vibrateMock);
    for (const event of ["received", "signed", "agreed", "error"] as const) vibrate(event);
    expect(new Set(vibrateMock.mock.calls.map(([pattern]) => JSON.stringify(pattern))).size).toBe(4);
    setProperty(navigator, "vibrate", undefined);
    expect(() => vibrate("received")).not.toThrow();
  });

  it("plays quiet short tones below 1.5 kHz and tolerates missing AudioContext", () => {
    setProperty(window, "AudioContext", undefined);
    expect(() => playSound("received")).not.toThrow();

    const frequencies: number[] = [];
    const stops: number[] = [];
    class FakeAudioContext {
      currentTime = 0;
      state = "running";
      destination = {};
      createOscillator() {
        const oscillator = {
          type: "",
          frequency: { setValueAtTime: (frequency: number) => frequencies.push(frequency) },
          connect: vi.fn(),
          start: vi.fn(),
          stop: (time: number) => stops.push(time),
        };
        return oscillator;
      }
      createGain() {
        return {
          gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
        };
      }
    }
    setProperty(window, "AudioContext", FakeAudioContext);
    playSound("agreed");
    expect(frequencies).toHaveLength(3);
    expect(frequencies.every((frequency) => frequency < 1_500)).toBe(true);
    expect(stops.every((time) => time <= 0.4)).toBe(true);
  });

  it("keeps the screen awake, reacquires after visibility changes, and releases", async () => {
    const release = vi.fn(async () => undefined);
    const sentinel = new EventTarget() as WakeLockSentinel;
    Object.defineProperty(sentinel, "release", { value: release });
    const request = vi.fn(async () => sentinel);
    setProperty(navigator, "wakeLock", { request });
    const releaseLock = await keepScreenOn();
    expect(request).toHaveBeenCalledWith("screen");
    releaseLock();
    expect(release).toHaveBeenCalledOnce();

    setProperty(navigator, "wakeLock", undefined);
    await expect(keepScreenOn()).resolves.toBeTypeOf("function");
  });
});
