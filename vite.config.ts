import { mkdir, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;

function isLoopback(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress ?? "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/** Encodes mono 32-bit float PCM as a WAV file. */
function floatWav(samples: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20); // IEEE float
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(32, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

/**
 * Development-only endpoint that saves microphone captures to `captures/` so
 * failed acoustic tests can be analyzed offline. It only accepts requests from
 * this machine and is not part of production builds.
 */
function captureSaver(): Plugin {
  return {
    name: "chirp-capture-saver",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__chirp/capture", (request, response) => {
        if (request.method !== "POST" || !isLoopback(request)) {
          response.statusCode = 403;
          response.end();
          return;
        }
        const url = new URL(request.url ?? "", "http://localhost");
        const sampleRate = Number(url.searchParams.get("sampleRate"));
        const label = (url.searchParams.get("label") ?? "capture").replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || "capture";
        if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
          response.statusCode = 400;
          response.end("Invalid sample rate.");
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        request.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_CAPTURE_BYTES) request.destroy();
          else chunks.push(chunk);
        });
        request.on("end", async () => {
          try {
            const directory = resolve(server.config.root, "captures");
            await mkdir(directory, { recursive: true });
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            const file = resolve(directory, `${stamp}-${label}.wav`);
            await writeFile(file, floatWav(Buffer.concat(chunks), sampleRate));
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ file: `captures/${stamp}-${label}.wav` }));
          } catch (error) {
            response.statusCode = 500;
            response.end(error instanceof Error ? error.message : "Could not save the capture.");
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [captureSaver()],
  test: {
    include: ["src/**/*.test.ts"],
  },
});
