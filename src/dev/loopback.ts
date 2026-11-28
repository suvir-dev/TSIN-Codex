/**
 * Development-only speaker-to-microphone loopback harness. It plays a test
 * plan, records the microphone through the same capture worklet as the app,
 * and saves both signals with the dev server's capture endpoint.
 */
import { buildTestPlan } from "./test-plan";

interface LoopbackResult {
  status: "idle" | "running" | "done" | "error";
  error?: string;
  sampleRate?: number;
  baseLatency?: number;
  outputLatency?: number;
  trackSettings?: MediaTrackSettings;
  captureSamples?: number;
  capturePeak?: number;
  playedFile?: string;
  capturedFile?: string;
  segments?: Array<{ name: string; start: number; length: number; text?: string }>;
}

const result: LoopbackResult = { status: "idle" };
(window as unknown as { __loopbackResult: LoopbackResult }).__loopbackResult = result;

const log = document.querySelector<HTMLPreElement>("#log")!;
const button = document.querySelector<HTMLButtonElement>("#run")!;

function show(): void {
  log.textContent = JSON.stringify(result, null, 2);
}

async function upload(samples: Float32Array, sampleRate: number, label: string): Promise<string> {
  const response = await fetch(`/__chirp/capture?sampleRate=${sampleRate}&label=${label}`, {
    method: "POST",
    body: samples.slice().buffer,
  });
  if (!response.ok) throw new Error(`Upload failed: ${response.status}`);
  return ((await response.json()) as { file: string }).file;
}

async function run(): Promise<void> {
  Object.assign(result, { status: "running", error: undefined });
  show();
  const context = new AudioContext();
  await context.resume();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: { ideal: false },
      noiseSuppression: { ideal: false },
      autoGainControl: { ideal: false },
    },
    video: false,
  });
  try {
    const params = new URLSearchParams(location.search);
    const plan = await buildTestPlan(context.sampleRate, params);
    result.sampleRate = context.sampleRate;
    result.baseLatency = context.baseLatency;
    result.outputLatency = (context as AudioContext & { outputLatency?: number }).outputLatency;
    result.trackSettings = stream.getAudioTracks()[0]?.getSettings();
    result.segments = plan.segments;
    show();

    await context.audioWorklet.addModule(new URL("../lib/pcm-capture-worklet.js", import.meta.url));
    const source = context.createMediaStreamSource(stream);
    const processor = new AudioWorkletNode(context, "chirp-pcm-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
    });
    const mute = context.createGain();
    mute.gain.value = 0;
    const chunks: Float32Array[] = [];
    processor.port.onmessage = (event: MessageEvent<Float32Array>) => chunks.push(event.data);
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);

    await new Promise((resolve) => setTimeout(resolve, 400));
    const buffer = context.createBuffer(1, plan.samples.length, context.sampleRate);
    buffer.getChannelData(0).set(plan.samples);
    const player = context.createBufferSource();
    player.buffer = buffer;
    player.connect(context.destination);
    await new Promise<void>((resolve) => {
      player.onended = () => resolve();
      player.start();
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    processor.port.onmessage = null;
    source.disconnect();
    processor.disconnect();

    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const captured = new Float32Array(total);
    let offset = 0;
    let peak = 0;
    for (const chunk of chunks) {
      captured.set(chunk, offset);
      offset += chunk.length;
      for (const value of chunk) peak = Math.max(peak, Math.abs(value));
    }
    result.captureSamples = total;
    result.capturePeak = peak;
    const label = params.get("label") ?? "loopback";
    result.playedFile = await upload(plan.samples, context.sampleRate, `${label}-played`);
    result.capturedFile = await upload(captured, context.sampleRate, `${label}-captured`);
    result.status = "done";
  } catch (error) {
    result.status = "error";
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    for (const track of stream.getTracks()) track.stop();
    await context.close();
    show();
  }
}

button.addEventListener("click", () => {
  void run().catch((error: unknown) => {
    result.status = "error";
    result.error = error instanceof Error ? error.message : String(error);
    show();
  });
});
show();
