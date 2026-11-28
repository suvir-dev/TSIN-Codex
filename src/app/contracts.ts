export interface ReceivedMessage {
  text: string;
  receivedAt: number;
}

export type ReceiverState =
  | "ready"
  | "requesting-microphone"
  | "listening"
  | "stopped"
  | "unsupported"
  | "error";

/** Why a sound in the band didn't become a message. */
export type ReceiverVerdict = "not-chirp" | "damaged" | "partial" | "weak" | "marginal" | "garbled";

/** What the receiver can tell about sound in the band before (or instead of) a message. */
export type ReceiverSignal =
  /** Sustained sound in the band: possibly a message arriving. */
  /** `chirpLike` is null until about a second in, when there's enough to tell. */
  | { kind: "hearing"; snrDb: number; chirpLike: boolean | null }
  /** The sound stopped. */
  | { kind: "quiet" }
  /** Sound was heard but no message came out of it, with measurements. */
  | {
      kind: "undecoded";
      verdict: ReceiverVerdict;
      /** For "partial": "start" if listening began mid-sound, "end" if it stopped mid-sound. */
      missed: "start" | "end" | null;
      durationMs: number;
      /** Typical level above the room's background noise, dB. */
      snrDb: number;
      peakSnrDb: number;
      /** Share of the sound with Chirp-like tones, 0–1. */
      chirpShare: number;
      shortestMessageMs: number;
    };

/** Live reading while listening. */
export interface ReceiverLevel {
  /** Loudness above the room's background, from 0 (background) to 1 (strong). */
  level: number;
  /** True while a sound is being followed. */
  active: boolean;
  /** Typical level of the current sound above the background, dB. */
  snrDb: number;
  chirpLike: boolean | null;
}

export interface ReceiverHandlers {
  onMessage(message: ReceivedMessage): void;
  /** Binary data starting with 0xF5, such as an agreement message. */
  onData?(bytes: Uint8Array): void;
  onStatus(state: ReceiverState, detail?: string): void;
  onSignal?(signal: ReceiverSignal): void;
  onLevel?(level: ReceiverLevel): void;
}

export interface SimulationConditions {
  /** Integer level: 0 clean, 1 low, 2 medium, 3 high. */
  noiseLevel: number;
  /** Integer level of simulated room echo: 0 none, 1 light, 2 medium, 3 strong. */
  echoLevel: number;
}

export interface SimulationResult {
  passed: boolean;
  decodedText?: string;
  detail?: string;
}

/** Frequency band shared by sending, listening, and simulation. */
export interface SoundSettings {
  /** Lowest tone of the band in Hz; the band is about 4.3 kHz wide. */
  bandStartHz: number;
}

/** Adapter boundary between the UI and the acoustic/protocol implementation. */
export interface ChirpPort {
  send(text: string, settings: SoundSettings): Promise<void>;
  /** Chirps binary data; `onStart` gets the airtime in ms when playback begins. */
  sendBytes(bytes: Uint8Array, settings: SoundSettings, onStart?: (airtimeMs: number) => void): Promise<void>;
  startReceive(handlers: ReceiverHandlers, settings: SoundSettings): Promise<void>;
  stopReceive(): Promise<void>;
  simulate(text: string, conditions: SimulationConditions, settings: SoundSettings): Promise<SimulationResult>;
}
