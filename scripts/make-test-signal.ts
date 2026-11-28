/** Writes the loopback test plan as a WAV plus a JSON segment manifest. */
import { writeFileSync } from "node:fs";
import { buildTestPlan } from "../src/dev/test-plan";
import { writeWav } from "./wav";

/** Usage: make-test-signal.ts <out.wav> [plan] [sampleRate] [protocol] [volume] */
export async function main(args: string[]): Promise<void> {
  const [output, plan = "sweep,hello,medium,long", rate = "48000", protocol, volume] = args;
  const sampleRate = Number(rate);
  const params = new URLSearchParams({ plan });
  if (protocol) params.set("protocol", protocol);
  if (volume) params.set("volume", volume);
  const built = await buildTestPlan(sampleRate, params);
  writeWav(output, built.samples, sampleRate);
  writeFileSync(output.replace(/\.wav$/, ".json"), JSON.stringify({ sampleRate, segments: built.segments }, null, 2));
  console.log(`Wrote ${output} (${(built.samples.length / sampleRate).toFixed(1)} s)`);
}
