/** Types for the parts of the ggwave Emscripten module (npm "ggwave" 0.4) that Chirp uses. */
declare module "ggwave" {
  export interface GgwaveParameters {
    payloadLength: number;
    sampleRateInp: number;
    sampleRateOut: number;
    sampleRate: number;
    samplesPerFrame: number;
    soundMarkerThreshold: number;
    sampleFormatInp: unknown;
    sampleFormatOut: unknown;
    operatingMode: number;
  }

  /** Embind enum value. */
  export interface GgwaveEnumValue {
    value: number;
  }

  export interface GgwaveModule {
    ProtocolId: Record<string, GgwaveEnumValue>;
    getDefaultParameters(): GgwaveParameters;
    /** Returns an instance id, or -1 when no more instances are available. */
    init(parameters: GgwaveParameters): number;
    free(instance: number): void;
    /** Returns a view of float32 PCM bytes in module memory; copy it before the next call. */
    encode(instance: number, payload: Uint8Array | string, protocol: GgwaveEnumValue, volume: number): Int8Array;
    /** Feeds float32 PCM bytes; returns a view of decoded payload bytes (empty if none yet). */
    decode(instance: number, samples: Int8Array): Int8Array;
    disableLog(): void;
    enableLog(): void;
    rxToggleProtocol(protocol: GgwaveEnumValue, state: number): void;
    txToggleProtocol(protocol: GgwaveEnumValue, state: number): void;
  }

  const factory: (overrides?: { print?: (text: string) => void; printErr?: (text: string) => void }) => Promise<GgwaveModule>;
  export default factory;
}
