import { mkdir, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { handleExtractTerms } from "./server/extract-terms";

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

/** Reads a request body, refusing anything over `limit` bytes. */
function readBody(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        resolveBody(null);
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on("end", () => resolveBody(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

/**
 * POST /api/extract-terms on the dev server, using the same handler as the
 * Vercel function. The API key comes from .env.local on this machine and is
 * only ever used here, on the server side.
 */
function extractTermsDev(env: Record<string, string | undefined>): Plugin {
  return {
    name: "chirp-extract-terms",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/api/extract-terms", async (request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.setHeader("Cache-Control", "no-store");
        if (request.method !== "POST") {
          response.statusCode = 405;
          response.end(JSON.stringify({ error: { code: "bad-request", message: "Use POST." } }));
          return;
        }
        const raw = await readBody(request, 6 * 1024 * 1024).catch(() => null);
        let body: unknown = null;
        try {
          body = raw ? JSON.parse(raw.toString("utf8")) : null;
        } catch {
          /* Reported as a bad request by the handler. */
        }
        const result = await handleExtractTerms(body, { env });
        response.statusCode = result.status;
        response.end(JSON.stringify(result.body));
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    captureSaver(),
    extractTermsDev({ ...process.env, ...loadEnv(mode, process.cwd(), "") }),
    // `npm run dev:https`: a self-signed certificate, so phones on the LAN get the secure context the microphone needs.
    mode === "https" && basicSsl(),
  ],
  // Pre-bundle dependencies that are imported lazily (ggwave) or only by some
  // screens, so the dev server never re-bundles mid-session and leaves an open
  // page pointing at an outdated copy.
  optimizeDeps: {
    include: ["ggwave", "qrcode", "@noble/curves/ed25519.js", "@noble/hashes/sha2.js"],
  },
  test: {
    include: ["src/**/*.test.ts", "server/**/*.test.ts"],
  },
}));
