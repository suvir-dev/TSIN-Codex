/** Browser audio adapter. Protocol and signal processing live in sibling modules. */

import { ProtocolError } from "./protocol";
import { impairSamples } from "./channel";
import type { SampleImpairments } from "./channel";
import {
  AUDIBLE_BAND_START_HZ,
  DEFAULT_WAVE_PROFILE,
  GGWAVE_SAMPLE_RATE,
  WaveReceiver,
  bandRange,
  encodeBytesToWaveform,
  encodeToWaveform,
  loadGgwave,
  receiveAll,
} from "./wave";
import type { WaveEvent, WaveProfile } from "./wave";
import { ReceptionMonitor } from "./signal";
import type { ReceptionFeedback, ReceptionMeter } from "./signal";

export type AudioIOErrorCode =
  | "audio-unsupported"
  | "microphone-unsupported"
  | "microphone-denied"
  | "microphone-unavailable"
  | "microphone-in-use"
  | "receiver-already-running";

export class AudioIOError extends Error {
  constructor(
    readonly code: AudioIOErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AudioIOError";
  }
}

export interface ReceiveStatus {
  state: "listening" | "stopped" | "received" | "warning" | "error";
  message: string;
  code?: string;
  sampleRate?: number;
  trackSettings?: MediaTrackSettings;
  warnings?: string[];
}

export interface ReceiveHandlers {
  onMessage: (message: string) => void;
  /** Binary data starting with 0xF5, such as an agreement message. */
  onData?: (bytes: Uint8Array) => void;
  onStatus: (status: ReceiveStatus) => void;
  /** Sound in the band that may be a message, and whether it went undecoded. */
  onSignal?: (feedback: ReceptionFeedback) => void;
  /** Live in-band level while listening, about 47 times a second. */
  onLevel?: (meter: ReceptionMeter) => void;
}

/** Which frequency band to send or listen on; both devices must use the same one. */
export interface SoundSettings {
  bandStartHz: number;
}

export const DEFAULT_SOUND_SETTINGS: Readonly<SoundSettings> = Object.freeze({ bandStartHz: AUDIBLE_BAND_START_HZ });

/** "15.0–19.3 kHz" style label for a band. */
export function describeBand(bandStartHz: number): string {
  const { low, high } = bandRange(bandStartHz);
  return `${(low / 1000).toFixed(1)}–${(high / 1000).toFixed(1)} kHz`;
}

export interface SimulateResult {
  decodedText: string;
  passed: boolean;
  error?: string;
}

interface CaptureSession {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: AudioWorkletNode;
  silentGain: GainNode;
  handlers: ReceiveHandlers;
  trackSettings: MediaTrackSettings;
  receiver: WaveReceiver;
  monitor: ReceptionMonitor;
  messagesReceived: number;
  /** Sounds heard in the band that never produced a message. */
  undecodedHeard: number;
  /** Raw audio kept only when capture saving is enabled for debugging. */
  savedChunks: Float32Array[] | null;
  savedSamples: number;
}

interface PendingStart {
  context: AudioContext;
  handlers: ReceiveHandlers;
  stream?: MediaStream;
  cancelled: boolean;
}

/** Longest recording kept for `?save-captures` debugging. */
const MAX_SAVED_SECONDS = 120;
let activeCapture: CaptureSession | null = null;
let pendingStart: PendingStart | null = null;

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor {
  if (typeof window === "undefined") {
    throw new AudioIOError("audio-unsupported", "Browser audio is only available in a web page.");
  }
  const browserWindow = window as Window & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  const constructor = browserWindow.AudioContext ?? browserWindow.webkitAudioContext;
  if (!constructor) {
    throw new AudioIOError("audio-unsupported", "This browser does not support Web Audio.");
  }
  return constructor;
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function notifyStatus(handlers: ReceiveHandlers, status: ReceiveStatus): void {
  try { handlers.onStatus(status); } catch { /* Status rendering must not break capture cleanup. */ }
}

function closeContext(context: AudioContext): void {
  if (context.state !== "closed") void context.close().catch(() => undefined);
}

/**
 * The microphone's audio context, kept running between listening sessions.
 * Phones (iPhones especially) only start an audio context from a tap, so
 * reusing the one started by "Start listening" lets the app listen again
 * right after chirping, without another tap. Only the microphone itself is
 * released between sessions, so the phone's speaker goes back to normal.
 */
let captureContext: AudioContext | null = null;
const workletReady = new WeakSet<AudioContext>();

function getCaptureContext(): AudioContext {
  if (captureContext && captureContext.state !== "closed") return captureContext;
  const AudioContextClass = getAudioContextConstructor();
  // ggwave decodes at 48 kHz; ask the browser to capture at that rate.
  try {
    captureContext = new AudioContextClass({ sampleRate: GGWAVE_SAMPLE_RATE });
  } catch {
    captureContext = new AudioContextClass();
  }
  return captureContext;
}

/**
 * Call from a tap: starts both audio contexts (speaker and microphone) while
 * the phone allows it, so the app can chirp and listen later without a tap.
 * Doesn't ask for the microphone; that happens when listening starts.
 */
export function unlockAudio(): void {
  unlockPlayback();
  try {
    const context = getCaptureContext();
    if (context.state !== "running") void context.resume().catch(() => undefined);
  } catch {
    /* No Web Audio: listening will report the problem. */
  }
}

/** Keeps a healthy capture context for next time; drops one that failed to start. */
function releaseCaptureContext(context: AudioContext, healthy: boolean): void {
  if (healthy && context.state === "running") return;
  if (captureContext === context) captureContext = null;
  closeContext(context);
}

function browserError(error: unknown): { code: AudioIOErrorCode; message: string } {
  const name = typeof error === "object" && error !== null && "name" in error
    ? String((error as { name: unknown }).name)
    : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return { code: "microphone-denied", message: "Microphone access was denied. Allow it in browser settings and try again." };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return { code: "microphone-unavailable", message: "No microphone was found. Connect a microphone and try again." };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return { code: "microphone-in-use", message: "The microphone could not be opened. It may be in use by another app." };
  }
  return {
    code: "microphone-unsupported",
    message: error instanceof Error ? error.message : "The browser could not start microphone capture.",
  };
}

function processingWarnings(settings: MediaTrackSettings): string[] {
  const warnings: string[] = [];
  const controls: Array<[keyof MediaTrackSettings, string]> = [
    ["echoCancellation", "Echo cancellation"],
    ["noiseSuppression", "Noise suppression"],
    ["autoGainControl", "Automatic gain control"],
  ];
  for (const [key, label] of controls) {
    if (settings[key] === true) {
      warnings.push(`${label} is still enabled and may change the received tones.`);
    }
  }
  return warnings;
}

/**
 * Silence played after every chirp. A phone is still sending the last part of
 * the sound to its speaker when playback reports "ended" (iPhone Safari doesn't
 * report that delay at all). Reopening the microphone then switches the phone
 * to call-style audio and cuts the tail, which holds ggwave's end marker, so
 * the other phone can't decode the message. The silent tail makes "ended"
 * mean the real sound has already left the speaker.
 */
export const CHIRP_TAIL_MS = 600;
/** Never hand the audio back sooner than this after a chirp, whatever latency the browser reports. */
const MIN_DRAIN_MS = 300;

/** The chirp followed by `tailMs` of silence. */
export function withTrailingSilence(samples: Float32Array, sampleRate: number, tailMs = CHIRP_TAIL_MS): Float32Array {
  const padded = new Float32Array(samples.length + Math.round((sampleRate * tailMs) / 1000));
  padded.set(samples);
  return padded;
}

function playbackDrainMs(context: AudioContext): number {
  const contextWithOutputLatency = context as AudioContext & { outputLatency?: number };
  const baseLatency = Number.isFinite(context.baseLatency) ? context.baseLatency : 0;
  const outputLatency = Number.isFinite(contextWithOutputLatency.outputLatency)
    ? contextWithOutputLatency.outputLatency!
    : 0;
  return Math.min(1_500, Math.max(MIN_DRAIN_MS, Math.ceil((baseLatency + outputLatency + 0.05) * 1000)));
}

/**
 * Capture saving is a development aid, enabled with `?save-captures` on the
 * local dev server only; production builds remove it entirely.
 */
function captureSavingEnabled(): boolean {
  return import.meta.env.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).has("save-captures");
}

async function saveCapture(samples: Float32Array, sampleRate: number): Promise<void> {
  try {
    await fetch(`/__chirp/capture?sampleRate=${sampleRate}&label=receiver`, { method: "POST", body: samples.slice().buffer });
  } catch {
    /* Saving only works on the local dev server; ignore failures elsewhere. */
  }
}

/** Plays one message. Call from a direct user action so browsers can resume audio. */
export async function send(
  text: string,
  settings: SoundSettings = DEFAULT_SOUND_SETTINGS,
  profile: WaveProfile = DEFAULT_WAVE_PROFILE,
): Promise<void> {
  await play(await encodeToWaveform(text, profile, settings.bandStartHz));
}

/**
 * Plays binary data (1–128 bytes starting with 0xF5, such as an agreement
 * message). `onStart` receives the airtime in milliseconds when playback begins.
 */
export async function sendBytes(
  bytes: Uint8Array,
  settings: SoundSettings = DEFAULT_SOUND_SETTINGS,
  onStart?: (airtimeMs: number) => void,
  profile: WaveProfile = DEFAULT_WAVE_PROFILE,
): Promise<void> {
  await play(await encodeBytesToWaveform(bytes, profile, settings.bandStartHz), onStart);
}

/**
 * One playback context, kept running between sends. Phones (especially
 * iPhones) only let audio start inside a tap, so it is created and resumed by
 * `unlockPlayback()` from a tap handler and then reused, including for sends
 * that happen later without a tap, such as an automatic reply.
 */
let playbackContext: AudioContext | null = null;

function getPlaybackContext(): AudioContext {
  if (!playbackContext || playbackContext.state === "closed") {
    playbackContext = new (getAudioContextConstructor())();
  }
  return playbackContext;
}

/** Call from a tap or press handler so later sends can play without one. */
export function unlockPlayback(): void {
  try {
    const context = getPlaybackContext();
    if (context.state !== "running") void context.resume().catch(() => undefined);
    // A silent one-sample buffer completes the unlock on iOS.
    const source = context.createBufferSource();
    source.buffer = context.createBuffer(1, 1, context.sampleRate);
    source.connect(context.destination);
    source.start();
  } catch {
    /* No Web Audio: sending will report the problem. */
  }
}

/** iPhone Safari's audio session (Safari 16.4+), where available. */
type AudioSessionLike = { type: string };

/**
 * Plays through the loudspeaker even with an iPhone's silent switch on, by
 * using the "playback" audio session while the chirp plays. The previous type
 * is restored afterwards, before the microphone opens again.
 */
async function withPlaybackSession<T>(action: () => Promise<T>): Promise<T> {
  const session = (navigator as Navigator & { audioSession?: AudioSessionLike }).audioSession;
  let previous: string | undefined;
  try {
    if (session) {
      previous = session.type;
      session.type = "playback";
    }
  } catch {
    previous = undefined;
  }
  try {
    return await action();
  } finally {
    try {
      if (session && previous !== undefined) session.type = previous;
    } catch {
      /* Nothing to restore. */
    }
  }
}

async function play(samples: Float32Array, onStart?: (airtimeMs: number) => void): Promise<void> {
  return withPlaybackSession(() => playSamples(samples, onStart));
}

async function playSamples(samples: Float32Array, onStart?: (airtimeMs: number) => void): Promise<void> {
  const context = getPlaybackContext();
  if (context.state !== "running") {
    await Promise.race([context.resume().catch(() => undefined), new Promise((resolve) => window.setTimeout(resolve, 1_500))]);
  }
  if (context.state !== "running") {
    throw new AudioIOError("audio-unsupported", "The browser could not start audio playback. Tap to send.");
  }
  // ggwave renders at 48 kHz; Web Audio resamples the buffer to the device rate.
  const padded = withTrailingSilence(samples, GGWAVE_SAMPLE_RATE);
  const buffer = context.createBuffer(1, padded.length, GGWAVE_SAMPLE_RATE);
  buffer.getChannelData(0).set(padded);

  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(
        () => reject(new AudioIOError("audio-unsupported", "Audio playback did not finish.")),
        Math.ceil((samples.length / GGWAVE_SAMPLE_RATE) * 1000) + 5_000,
      );
      source.onended = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      try {
        source.start();
        try { onStart?.(Math.round((samples.length / GGWAVE_SAMPLE_RATE) * 1000)); } catch { /* UI errors must not stop playback. */ }
      } catch (error) {
        window.clearTimeout(timeout);
        reject(error);
      }
    });
    await new Promise((resolve) => window.setTimeout(resolve, playbackDrainMs(context)));
  } finally {
    source.disconnect();
  }
}

/**
 * Tells the reception monitor what the decoder made of a sound: text and
 * binary data both count as decoded; anything else was heard but damaged.
 */
export function noteDecodeEvent(monitor: ReceptionMonitor, event: WaveEvent): ReceptionFeedback[] {
  return event.type === "error" ? monitor.noteDamaged() : monitor.noteMessage();
}

function reportEvents(session: CaptureSession, events: WaveEvent[]): void {
  for (const event of events) {
    reportSignal(session, noteDecodeEvent(session.monitor, event));
    if (event.type === "data") {
      session.messagesReceived += 1;
      try { session.handlers.onData?.(event.bytes); } catch { /* UI errors must not stop capture. */ }
      notifyStatus(session.handlers, {
        state: "received",
        message: "Agreement message received and checksum verified.",
        sampleRate: session.context.sampleRate,
        trackSettings: session.trackSettings,
      });
    } else if (event.type === "message") {
      session.messagesReceived += 1;
      try { session.handlers.onMessage(event.text); } catch { /* UI errors must not stop capture. */ }
      notifyStatus(session.handlers, {
        state: "received",
        message: "Message received and checksum verified.",
        sampleRate: session.context.sampleRate,
        trackSettings: session.trackSettings,
      });
    }
    // Errors: the monitor reports the sound as damaged once it ends.
  }
}

function reportSignal(session: CaptureSession, feedback: ReceptionFeedback[]): void {
  for (const item of feedback) {
    if (item.type === "undecoded") session.undecodedHeard += 1;
    try { session.handlers.onSignal?.(item); } catch { /* UI errors must not stop capture. */ }
  }
}

/** Starts explicit microphone capture. Messages are decoded and reported while listening. */
export async function startReceive(
  handlers: ReceiveHandlers,
  settings: SoundSettings = DEFAULT_SOUND_SETTINGS,
): Promise<void> {
  if (activeCapture || pendingStart) {
    const error = new AudioIOError("receiver-already-running", "The receiver is already listening.");
    notifyStatus(handlers, { state: "error", code: error.code, message: error.message });
    throw error;
  }
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    const error = new AudioIOError("microphone-unsupported", "This browser cannot access a microphone. Try a recent browser over HTTPS or localhost.");
    notifyStatus(handlers, { state: "error", code: error.code, message: error.message });
    throw error;
  }

  let context: AudioContext;
  try {
    context = getCaptureContext();
  } catch (error) {
    const result = browserError(error);
    notifyStatus(handlers, { state: "error", code: result.code, message: result.message });
    throw error;
  }

  const pending: PendingStart = { context, handlers, cancelled: false };
  pendingStart = pending;
  // Start/resume while still in the explicit click handler, before awaiting permission.
  const resumePromise = context.resume().catch(() => undefined);
  void loadGgwave().catch(() => undefined);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: { ideal: false },
        noiseSuppression: { ideal: false },
        autoGainControl: { ideal: false },
      },
      video: false,
    });
    pending.stream = stream;
    if (pendingStart !== pending || pending.cancelled) {
      stopTracks(stream);
      releaseCaptureContext(context, true);
      return;
    }

    await resumePromise;
    if (context.state !== "running") {
      throw new AudioIOError("audio-unsupported", "The browser did not start microphone audio processing. Try pressing Listen again.");
    }
    const track = stream.getAudioTracks()[0];
    if (!track) throw new AudioIOError("microphone-unavailable", "The selected input has no audio track.");
    const trackSettings = typeof track.getSettings === "function" ? track.getSettings() : {};
    const receiver = await WaveReceiver.create(context.sampleRate, settings.bandStartHz);

    if (!context.audioWorklet || typeof AudioWorkletNode === "undefined") {
      throw new AudioIOError("microphone-unsupported", "This browser does not support AudioWorklet microphone capture.");
    }
    if (!workletReady.has(context)) {
      await context.audioWorklet.addModule(new URL("./pcm-capture-worklet.js", import.meta.url));
      workletReady.add(context);
    }
    if (pendingStart !== pending || pending.cancelled) {
      receiver.close();
      stopTracks(stream);
      releaseCaptureContext(context, true);
      return;
    }

    const source = context.createMediaStreamSource(stream);
    const processor = new AudioWorkletNode(context, "chirp-pcm-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
    });
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    const session: CaptureSession = {
      stream,
      context,
      source,
      processor,
      silentGain,
      handlers,
      trackSettings,
      receiver,
      monitor: new ReceptionMonitor(),
      messagesReceived: 0,
      undecodedHeard: 0,
      savedChunks: captureSavingEnabled() ? [] : null,
      savedSamples: 0,
    };

    processor.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (activeCapture !== session || !(event.data instanceof Float32Array)) return;
      if (session.savedChunks && session.savedSamples < context.sampleRate * MAX_SAVED_SECONDS) {
        session.savedChunks.push(event.data);
        session.savedSamples += event.data.length;
      }
      const events = session.receiver.push(event.data);
      reportSignal(session, session.monitor.pushFrames(session.receiver.takeBandFrames()));
      reportEvents(session, events);
      try { session.handlers.onLevel?.(session.monitor.meter()); } catch { /* UI errors must not stop capture. */ }
    };
    receiver.takeBandFrames();

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(context.destination);
    activeCapture = session;
    pendingStart = null;

    const warnings = processingWarnings(trackSettings);
    notifyStatus(handlers, {
      state: warnings.length > 0 ? "warning" : "listening",
      message: warnings.length > 0
        ? "Listening, but browser audio processing may affect the tones."
        : `Listening on ${describeBand(settings.bandStartHz)}. Messages appear here as soon as they are decoded.`,
      sampleRate: context.sampleRate,
      trackSettings,
      warnings,
    });
  } catch (error) {
    if (pendingStart === pending) pendingStart = null;
    if (pending.cancelled) return;
    if (pending.stream) stopTracks(pending.stream);
    releaseCaptureContext(context, false);
    const result = error instanceof AudioIOError || error instanceof ProtocolError
      ? { code: error.code, message: error.message }
      : browserError(error);
    notifyStatus(handlers, { state: "error", code: result.code, message: result.message });
    throw error instanceof Error ? error : new Error(result.message);
  }
}

function finishCapture(session: CaptureSession): void {
  if (activeCapture !== session) return;
  activeCapture = null;
  session.processor.port.onmessage = null;
  try { session.source.disconnect(); } catch { /* already disconnected */ }
  try { session.processor.disconnect(); } catch { /* already disconnected */ }
  try { session.silentGain.disconnect(); } catch { /* already disconnected */ }
  stopTracks(session.stream);
  const sampleRate = session.context.sampleRate;
  releaseCaptureContext(session.context, true);

  reportEvents(session, session.receiver.close());
  reportSignal(session, session.monitor.flush());
  if (import.meta.env.DEV && session.savedChunks && session.savedSamples > 0) {
    const samples = new Float32Array(session.savedSamples);
    let offset = 0;
    for (const chunk of session.savedChunks) {
      samples.set(chunk.subarray(0, Math.min(chunk.length, samples.length - offset)), offset);
      offset += chunk.length;
      if (offset >= samples.length) break;
    }
    void saveCapture(samples, sampleRate);
  }
  const count = session.messagesReceived;
  notifyStatus(session.handlers, {
    state: "stopped",
    message: count > 0
      ? `Stopped listening. ${count} message${count === 1 ? "" : "s"} received.`
      : session.undecodedHeard > 0
        ? "Stopped listening. Sound was heard on this band, but no message could be decoded."
        : "Stopped listening. No message was detected.",
    sampleRate,
    trackSettings: session.trackSettings,
  });
}

/** Stops active or pending microphone startup. */
export function stopReceive(): void {
  if (activeCapture) {
    finishCapture(activeCapture);
    return;
  }
  if (pendingStart) {
    const pending = pendingStart;
    pendingStart = null;
    pending.cancelled = true;
    if (pending.stream) stopTracks(pending.stream);
    releaseCaptureContext(pending.context, true);
    notifyStatus(pending.handlers, { state: "stopped", message: "Microphone startup was cancelled." });
  }
}

/** Runs the same ggwave encode and streaming decode path without audio hardware. */
/**
 * Sends binary data through the simulated channel and returns every data
 * message decoded from it (normally one, equal to `bytes`).
 */
export async function simulateBytes(
  bytes: Uint8Array,
  impairments: SampleImpairments = {},
  settings: SoundSettings = DEFAULT_SOUND_SETTINGS,
  profile: WaveProfile = DEFAULT_WAVE_PROFILE,
): Promise<Uint8Array[]> {
  const transmitted = await encodeBytesToWaveform(bytes, profile, settings.bandStartHz);
  const received = impairSamples(transmitted, GGWAVE_SAMPLE_RATE, impairments);
  const events = await receiveAll(received, GGWAVE_SAMPLE_RATE, 1024, settings.bandStartHz);
  return events.flatMap((event) => (event.type === "data" ? [event.bytes] : []));
}

export async function simulate(
  text: string,
  impairments: SampleImpairments = {},
  settings: SoundSettings = DEFAULT_SOUND_SETTINGS,
  profile: WaveProfile = DEFAULT_WAVE_PROFILE,
): Promise<SimulateResult> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  try {
    const transmitted = await encodeToWaveform(text, profile, settings.bandStartHz);
    const received = impairSamples(transmitted, GGWAVE_SAMPLE_RATE, impairments);
    const events = await receiveAll(received, GGWAVE_SAMPLE_RATE, 1024, settings.bandStartHz);
    const message = events.find((event) => event.type === "message");
    if (message?.type === "message") {
      return message.text === text
        ? { decodedText: message.text, passed: true }
        : { decodedText: message.text, passed: false, error: "The decoded message did not match the original text." };
    }
    const failure = events.find((event) => event.type === "error");
    return {
      decodedText: "",
      passed: false,
      error: failure?.type === "error" ? failure.message : "No message was decoded from the simulated audio.",
    };
  } catch (error) {
    return {
      decodedText: "",
      passed: false,
      error: error instanceof Error ? error.message : "The simulator could not decode this message.",
    };
  }
}
