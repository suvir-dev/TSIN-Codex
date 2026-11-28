import "./style.css";
import type {
  ChirpPort,
  ReceiverLevel,
  ReceiverSignal,
  ReceiverState,
  SimulationConditions,
  SoundSettings,
} from "./app/contracts";
import { describeHearing, describeUndecoded } from "./app/feedback";
import { mountAgreementApp } from "./agreement/controller";
import { mountAiPanel } from "./agreement/ai";
import { getLang } from "./agreement/lang";
import { describeBand, send, sendBytes, simulate, startReceive, stopReceive } from "./lib/audio";
import type { SampleImpairments } from "./lib/channel";
import { AUDIBLE_BAND_START_HZ, MAX_BAND_START_HZ, ULTRASOUND_BAND_START_HZ, bandRange } from "./lib/wave";

const MAX_MESSAGE_BYTES = 128;

const BAND_STORAGE_KEY = "chirp.bandStartHz";

const audioPort: ChirpPort = {
  send,
  sendBytes: (bytes, settings, onStart) => sendBytes(bytes, settings, onStart),
  startReceive(handlers, settings) {
    return startReceive({
      onMessage: (text) => handlers.onMessage({ text, receivedAt: Date.now() }),
      onData: (bytes) => handlers.onData?.(bytes),
      onStatus: ({ state, message }) => {
        if (state === "listening") handlers.onStatus("listening", message);
        else if (state === "stopped") handlers.onStatus("stopped", message);
        else if (state === "error") handlers.onStatus("error", message);
        else if (state === "warning") handlers.onStatus("listening", message);
        // "received" needs no status change: onMessage shows the text and listening continues.
      },
      onSignal: (feedback) => {
        let signal: ReceiverSignal;
        if (feedback.type === "undecoded") {
          const { type: _type, ...report } = feedback;
          signal = { kind: "undecoded", ...report };
        } else if (feedback.type === "hearing") {
          signal = { kind: "hearing", snrDb: feedback.snrDb, chirpLike: feedback.chirpLike };
        } else {
          signal = { kind: "quiet" };
        }
        handlers.onSignal?.(signal);
      },
      onLevel: ({ levelDb, floorDb, active, snrDb, chirpLike }) => handlers.onLevel?.({
        level: Math.min(1, Math.max(0, (levelDb - floorDb) / 30)),
        active,
        snrDb,
        chirpLike,
      }),
    }, settings);
  },
  async stopReceive() {
    stopReceive();
  },
  async simulate(text, conditions, settings) {
    const noiseAmplitude = [0, 0.05, 0.2, 0.5][conditions.noiseLevel] ?? 0.05;
    const echo: SampleImpairments["echo"] = [
      undefined,
      { decayMs: 60, directToEchoDb: 10 },
      { decayMs: 100, directToEchoDb: 3 },
      { decayMs: 150, directToEchoDb: -3 },
    ][conditions.echoLevel];
    // Always include a realistic clock difference, a late start, and a speaker
    // limiter turning the sound down partway through, as measured on a MacBook.
    const result = await simulate(text, {
      noiseAmplitude,
      echo,
      timingScale: 1.00012,
      leadingSilenceMs: 400,
      gainChangeDb: -8,
      seed: 1,
    }, settings);
    return { passed: result.passed, decodedText: result.decodedText, detail: result.error };
  },
};

function requiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Required UI element not found: ${selector}`);
  }
  return element;
}

function formatTime(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(timestamp);
}

/** What the agreement flow needs from the Sound test section. */
export interface SoundTestHandle {
  settings(): SoundSettings;
  /** Stops the Sound test's receiver if it's listening. */
  releaseMicrophone(): Promise<void>;
}

export function mountApp(root: HTMLElement, port?: ChirpPort): SoundTestHandle {
  const form = requiredElement<HTMLFormElement>("#send-form");
  const messageInput = requiredElement<HTMLTextAreaElement>("#message");
  const byteCount = requiredElement<HTMLParagraphElement>("#byte-count");
  const byteWarning = requiredElement<HTMLParagraphElement>("#byte-warning");
  const sendButton = requiredElement<HTMLButtonElement>("#send-button");
  const sendStatus = requiredElement<HTMLParagraphElement>("#send-status");
  const listenButton = requiredElement<HTMLButtonElement>("#listen-button");
  const stopButton = requiredElement<HTMLButtonElement>("#stop-button");
  const receiverStatus = requiredElement<HTMLParagraphElement>("#receiver-status");
  const receiveStatus = requiredElement<HTMLParagraphElement>("#receive-status");
  const receivedText = requiredElement<HTMLParagraphElement>("#received-text");
  const receivedTime = requiredElement<HTMLTimeElement>("#received-time");
  const statusCard = requiredElement<HTMLElement>(".receiver-status-card");
  const signalVisual = requiredElement<HTMLElement>(".signal-visual");
  const noiseInput = requiredElement<HTMLInputElement>("#noise-level");
  const noiseValue = requiredElement<HTMLOutputElement>("#noise-value");
  const echoInput = requiredElement<HTMLInputElement>("#echo-level");
  const echoValue = requiredElement<HTMLOutputElement>("#echo-value");
  const simulateButton = requiredElement<HTMLButtonElement>("#simulate-button");
  const simulationStatus = requiredElement<HTMLParagraphElement>("#simulation-status");
  const bandInput = requiredElement<HTMLInputElement>("#band-start");
  const bandValue = requiredElement<HTMLOutputElement>("#band-value");
  const bandHint = requiredElement<HTMLParagraphElement>("#band-hint");
  const audiblePreset = requiredElement<HTMLButtonElement>("#band-audible");
  const ultrasoundPreset = requiredElement<HTMLButtonElement>("#band-ultrasound");

  let sending = false;
  let listening = false;
  let receiverState: ReceiverState = port ? "ready" : "unsupported";
  let bandStartHz = loadBandStart();
  let undecodedTimer: number | undefined;
  let pendingLevel: ReceiverLevel | null = null;
  let lastLiveText = 0;

  function setLevel(reading: ReceiverLevel): void {
    // Coalesce updates to one per animation frame.
    if (pendingLevel === null) {
      requestAnimationFrame(() => {
        const latest = pendingLevel;
        pendingLevel = null;
        if (!latest) return;
        signalVisual.style.setProperty("--level", latest.level.toFixed(2));
        // Keep the live numbers current while a sound is arriving, a few times a second.
        const now = performance.now();
        if (latest.active && statusCard.dataset.signal === "hearing" && now - lastLiveText > 300) {
          lastLiveText = now;
          receiveStatus.textContent = describeHearing(latest.snrDb, latest.chirpLike, describeBand(bandStartHz));
        }
      });
    }
    pendingLevel = reading;
  }

  function clearSignal(): void {
    window.clearTimeout(undecodedTimer);
    delete statusCard.dataset.signal;
    signalVisual.style.setProperty("--level", "0");
  }

  function showSignal(signal: ReceiverSignal): void {
    if (receiverState !== "listening") return;
    if (signal.kind === "hearing") {
      window.clearTimeout(undecodedTimer);
      statusCard.dataset.signal = "hearing";
      receiverStatus.textContent = "Picking up a signal…";
      receiveStatus.textContent = describeHearing(signal.snrDb, signal.chirpLike, describeBand(bandStartHz));
      receiveStatus.dataset.tone = "active";
    } else if (signal.kind === "quiet") {
      if (statusCard.dataset.signal === "hearing") {
        delete statusCard.dataset.signal;
        receiverStatus.textContent = "Listening for a nearby signal";
        receiveStatus.textContent = "The sound stopped. Finishing the decode…";
      }
    } else {
      const text = describeUndecoded(signal, describeBand(bandStartHz), bandStartHz);
      statusCard.dataset.signal = text.tone === "error" ? "undecoded" : "other-sound";
      receiverStatus.textContent = text.title;
      receiveStatus.textContent = text.detail;
      if (text.tone === "error") receiveStatus.dataset.tone = "error";
      else delete receiveStatus.dataset.tone;
      window.clearTimeout(undecodedTimer);
      undecodedTimer = window.setTimeout(() => {
        if (statusCard.dataset.signal !== "undecoded" && statusCard.dataset.signal !== "other-sound") return;
        delete statusCard.dataset.signal;
        if (receiverState === "listening") receiverStatus.textContent = "Listening for a nearby signal";
      }, 6_000);
    }
  }

  function loadBandStart(): number {
    try {
      const stored = Number(localStorage.getItem(BAND_STORAGE_KEY));
      if (stored >= AUDIBLE_BAND_START_HZ && stored <= MAX_BAND_START_HZ) return stored;
    } catch {
      /* Storage may be unavailable; fall back to the audible band. */
    }
    return AUDIBLE_BAND_START_HZ;
  }

  function soundSettings(): SoundSettings {
    return { bandStartHz };
  }

  function bandDescription(startHz: number): string {
    const { low } = bandRange(startHz);
    if (low <= AUDIBLE_BAND_START_HZ) return "Clearly audible. ggwave's standard band, and the most reliable.";
    if (low === ULTRASOUND_BAND_START_HZ) {
      return "ggwave's ultrasound band: faint or silent for most adults. Laptop speakers and mics are much weaker up here; in a noisy room, try a band around 11–13 kHz.";
    }
    if (low < 14_000) return "High-pitched and audible.";
    if (low < 17_000) return "Near-ultrasound: faint or silent for most adults. Many laptop speakers and mics get weaker up here.";
    return "Near-ultrasound: inaudible to most adults, but many laptop speakers and mics barely reach these frequencies.";
  }

  function updateBandControls(): void {
    bandInput.value = String(bandStartHz);
    bandValue.value = `Tones ${describeBand(bandStartHz)}`;
    const locked = !port || listening;
    bandHint.textContent = listening ? "Stop listening to change the band." : bandDescription(bandStartHz);
    bandInput.disabled = locked;
    audiblePreset.disabled = locked;
    ultrasoundPreset.disabled = locked;
    audiblePreset.setAttribute("aria-pressed", String(bandStartHz === AUDIBLE_BAND_START_HZ));
    ultrasoundPreset.setAttribute("aria-pressed", String(bandStartHz === ULTRASOUND_BAND_START_HZ));
  }

  function setBandStart(startHz: number): void {
    bandStartHz = Math.min(MAX_BAND_START_HZ, Math.max(AUDIBLE_BAND_START_HZ, startHz));
    try {
      localStorage.setItem(BAND_STORAGE_KEY, String(bandStartHz));
    } catch {
      /* Not remembering the band is fine. */
    }
    updateBandControls();
  }

  function getByteLength(): number {
    return new TextEncoder().encode(messageInput.value).length;
  }

  function updateSendControls(): void {
    const bytes = getByteLength();
    const valid = bytes > 0 && bytes <= MAX_MESSAGE_BYTES;
    byteCount.innerHTML = `${bytes} <span>/ ${MAX_MESSAGE_BYTES} bytes</span>`;
    byteWarning.hidden = bytes <= MAX_MESSAGE_BYTES;
    messageInput.setAttribute("aria-invalid", String(bytes > MAX_MESSAGE_BYTES));
    sendButton.disabled = !port || !valid || sending;
  }

  function updateSimulationControls(): void {
    simulateButton.disabled = !port || getByteLength() === 0 || getByteLength() > MAX_MESSAGE_BYTES;
    noiseInput.disabled = !port;
    echoInput.disabled = !port;
  }

  function setReceiverState(state: ReceiverState, detail?: string): void {
    receiverState = state;
    statusCard.dataset.state = state;
    if (state !== "listening") clearSignal();
    const stateLabel = {
      ready: "Ready to receive",
      "requesting-microphone": "Requesting microphone access…",
      listening: "Listening for a nearby signal",
      stopped: "Listening stopped",
      unsupported: "Receiver unavailable",
      error: "Receiver error",
    }[state];
    receiverStatus.textContent = state === "error" && detail
      ? `${stateLabel}: ${detail}`
      : stateLabel;
    receiverStatus.dataset.state = state;
    delete receiveStatus.dataset.tone;
    receiveStatus.textContent = detail ?? {
      ready: "Start listening when you’re ready. Microphone access is requested only then.",
      "requesting-microphone": "Waiting for microphone permission…",
      listening: "Listening is active. Stop whenever you like.",
      stopped: "The microphone has been released.",
      unsupported: "Listening controls will be available when the audio engine is integrated.",
      error: "The receiver could not start. Check microphone access and try again.",
    }[state];
    listenButton.disabled = !port || listening || state === "listening" || state === "requesting-microphone";
    stopButton.disabled = !port || !listening || state === "requesting-microphone";
    updateBandControls();
  }

  function updateRangeLabels(): void {
    const noiseLabels = ["Clean", "Low", "Medium", "High"];
    noiseValue.value = noiseLabels[Number(noiseInput.value)] ?? "Low";
    echoValue.value = ["None", "Light", "Medium", "Strong"][Number(echoInput.value)] ?? "Light";
  }

  messageInput.addEventListener("input", () => {
    updateSendControls();
    updateSimulationControls();
    if (getByteLength() > MAX_MESSAGE_BYTES) {
      sendStatus.textContent = "Shorten the message to 128 UTF-8 bytes before sending.";
    } else if (!port) {
      sendStatus.textContent = "Audio engine is not connected yet.";
    } else {
      sendStatus.textContent = "Ready to create a signal.";
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = messageInput.value;
    const bytes = new TextEncoder().encode(text).length;
    if (!port || bytes === 0 || bytes > MAX_MESSAGE_BYTES || sending) return;

    sending = true;
    sendButton.disabled = true;
    sendButton.setAttribute("aria-busy", "true");
    sendStatus.textContent = "Preparing the acoustic signal…";
    sendStatus.dataset.tone = "active";
    try {
      await port.send(text, soundSettings());
      sendStatus.textContent = `Transmission finished on ${describeBand(bandStartHz)}. The receiver may not have decoded it.`;
      sendStatus.dataset.tone = "success";
    } catch (error) {
      sendStatus.textContent = error instanceof Error ? error.message : "The message could not be sent.";
      sendStatus.dataset.tone = "error";
    } finally {
      sending = false;
      sendButton.removeAttribute("aria-busy");
      updateSendControls();
    }
  });

  listenButton.addEventListener("click", async () => {
    if (!port || listening) return;
    listening = true;
    setReceiverState("requesting-microphone");
    const settings = soundSettings();
    try {
      await port.startReceive({
        onMessage(message) {
          clearSignal();
          if (receiverState === "listening") receiverStatus.textContent = "Listening for a nearby signal";
          receivedText.textContent = message.text;
          receivedTime.dateTime = new Date(message.receivedAt).toISOString();
          receivedTime.textContent = formatTime(message.receivedAt);
          receiveStatus.textContent = "A message was decoded.";
          receiveStatus.dataset.tone = "success";
        },
        onStatus(state, detail) {
          if (state === "stopped" || state === "unsupported" || state === "error") {
            listening = false;
          }
          setReceiverState(state, detail);
        },
        onSignal: showSignal,
        onLevel: setLevel,
      }, settings);
      if (receiverState === "requesting-microphone" || receiverState === "ready") {
        setReceiverState("listening");
      }
    } catch (error) {
      listening = false;
      const detail = error instanceof Error ? error.message : undefined;
      setReceiverState("error", detail);
    }
  });

  stopButton.addEventListener("click", async () => {
    if (!port || !listening) return;
    stopButton.disabled = true;
    try {
      await port.stopReceive();
      listening = false;
      // The audio adapter reports the final decode result synchronously while
      // stopping. Preserve that status instead of replacing it with a generic
      // "microphone released" message. Keep a fallback for other adapters.
      if (receiverState === "listening" || receiverState === "requesting-microphone") {
        setReceiverState("stopped");
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "The receiver could not stop cleanly.";
      setReceiverState("error", detail);
    }
  });

  noiseInput.addEventListener("input", updateRangeLabels);
  bandInput.addEventListener("input", () => setBandStart(Number(bandInput.value)));
  audiblePreset.addEventListener("click", () => setBandStart(AUDIBLE_BAND_START_HZ));
  ultrasoundPreset.addEventListener("click", () => setBandStart(ULTRASOUND_BAND_START_HZ));
  echoInput.addEventListener("input", updateRangeLabels);

  simulateButton.addEventListener("click", async () => {
    if (!port) return;
    const text = messageInput.value;
    const bytes = new TextEncoder().encode(text).length;
    if (!text || bytes > MAX_MESSAGE_BYTES) return;

    const conditions: SimulationConditions = {
      noiseLevel: Number(noiseInput.value),
      echoLevel: Number(echoInput.value),
    };
    simulateButton.disabled = true;
    simulateButton.setAttribute("aria-busy", "true");
    simulationStatus.textContent = "Running the deterministic channel test…";
    simulationStatus.dataset.tone = "active";
    try {
      const result = await port.simulate(text, conditions, soundSettings());
      const passed = result.passed && result.decodedText === text;
      simulationStatus.textContent = passed
        ? "Round trip passed. The decoded message matches the original."
        : result.detail ?? "Round trip failed. The decoded message did not match.";
      simulationStatus.dataset.tone = passed ? "success" : "error";
    } catch (error) {
      simulationStatus.textContent = error instanceof Error ? error.message : "The simulation could not run.";
      simulationStatus.dataset.tone = "error";
    } finally {
      simulateButton.removeAttribute("aria-busy");
      updateSimulationControls();
    }
  });

  updateSendControls();
  updateSimulationControls();
  updateRangeLabels();
  updateBandControls();
  setReceiverState(port ? "ready" : "unsupported");
  if (!port) {
    sendStatus.textContent = "Audio engine is not connected yet. Sending is disabled.";
    simulationStatus.textContent = "Simulator is not connected yet. No result has been run.";
  }

  root.dataset.engineReady = String(Boolean(port));

  return {
    settings: soundSettings,
    async releaseMicrophone() {
      if (!port || !listening) return;
      await port.stopReceive();
      listening = false;
      setReceiverState("stopped");
    },
  };
}

document.documentElement.lang = getLang();

const appRoot = requiredElement<HTMLElement>("#app");

const soundTest = mountApp(appRoot, audioPort);
mountAgreementApp(requiredElement<HTMLElement>("#agreement-app"), {
  port: audioPort,
  soundSettings: () => soundTest.settings(),
  releaseMicrophone: () => soundTest.releaseMicrophone(),
  mountAi: (container, fill) => mountAiPanel(container, fill),
});
