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

/** What the receiver can tell about sound in the band before (or instead of) a message. */
export type ReceiverSignal =
  /** Sustained sound in the band: possibly a message arriving. */
  | { kind: "hearing" }
  /** The sound stopped. */
  | { kind: "quiet" }
  /** Sound was heard but no message came out of it. */
  | { kind: "undecoded"; reason: "damaged" | "unreadable"; durationMs: number };

export interface ReceiverHandlers {
  onMessage(message: ReceivedMessage): void;
  onStatus(state: ReceiverState, detail?: string): void;
  onSignal?(signal: ReceiverSignal): void;
  /** In-band loudness above the room's background, from 0 (background) to 1 (strong). */
  onLevel?(level: number): void;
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
  startReceive(handlers: ReceiverHandlers, settings: SoundSettings): Promise<void>;
  stopReceive(): Promise<void>;
  simulate(text: string, conditions: SimulationConditions, settings: SoundSettings): Promise<SimulationResult>;
}
