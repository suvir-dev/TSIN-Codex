// Runs a TypeScript module's exported `main(args)` with Vite's module
// resolution, so development scripts can import the app's sources directly.
// Usage: node scripts/run.mjs scripts/<name>.ts [args...]
import { createServer } from "vite";

const [, , modulePath, ...args] = process.argv;
if (!modulePath) {
  console.error("Usage: node scripts/run.mjs <module.ts> [args...]");
  process.exit(2);
}
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  logLevel: "error",
});
try {
  const module = await server.ssrLoadModule(`/${modulePath.replace(/^\.?\//, "")}`);
  await module.main(args);
} finally {
  await server.close();
}
