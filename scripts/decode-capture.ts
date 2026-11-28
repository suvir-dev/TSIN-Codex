/**
 * Decodes a recording with the same ggwave receiver the app uses.
 *
 * Usage:
 *   node scripts/run.mjs scripts/decode-capture.ts <captured.wav> [played.wav]
 *
 * With a played.wav (from make-test-signal.ts) the expected texts are known, so
 * it reports how many were decoded. Without it (for example a capture saved with
 * ?save-captures), it lists whatever was decoded.
 */
import { existsSync, readFileSync } from "node:fs";
import { WaveReceiver } from "../src/lib/wave";
import { readWav } from "./wav";

export async function main(args: string[]): Promise<void> {
  const [captured, played] = args;
  if (!captured) throw new Error("Usage: decode-capture.ts <captured.wav> [played.wav]");
  const { samples, sampleRate } = readWav(captured);
  const started = performance.now();
  const receiver = await WaveReceiver.create(sampleRate);
  const decoded: string[] = [];
  try {
    const chunk = 1024;
    for (let offset = 0; offset < samples.length + sampleRate / 2; offset += chunk) {
      const part = offset < samples.length ? samples.subarray(offset, offset + chunk) : new Float32Array(chunk);
      for (const event of receiver.push(part)) {
        const at = `${(offset / sampleRate).toFixed(2)}s`;
        if (event.type === "message") decoded.push(event.text);
        console.log(event.type === "message" ? `  message @${at}: "${event.text}"` : `  error @${at}: ${event.code} (${event.message})`);
      }
    }
  } finally {
    receiver.close();
  }
  console.log(`${captured}: ${(samples.length / sampleRate).toFixed(1)} s at ${sampleRate} Hz, decoded in ${Math.round(performance.now() - started)} ms`);

  const manifestPath = played?.replace(/\.wav$/, ".json");
  if (manifestPath && existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { segments: Array<{ name: string; text?: string }> };
    const expected = manifest.segments.filter((segment) => segment.text);
    for (const segment of expected) {
      console.log(`  ${decoded.includes(segment.text!) ? "OK  " : "MISS"} ${segment.name}: "${segment.text!.slice(0, 40)}"`);
    }
    console.log(`  decoded ${expected.filter((segment) => decoded.includes(segment.text!)).length}/${expected.length} expected messages`);
  }
}
