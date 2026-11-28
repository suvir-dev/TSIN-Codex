/**
 * Vercel Function for POST /api/extract-terms. The handler lives in
 * server/extract-terms.ts and is shared with the Vite dev server.
 * Set OPENAI_API_KEY in the Vercel project's environment variables.
 */
import { handleExtractTerms } from "../server/extract-terms.js";

declare const process: { env: Record<string, string | undefined> };

export async function POST(request: Request): Promise<Response> {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    /* Reported as a bad request below. */
  }
  const result = await handleExtractTerms(body, { env: process.env });
  return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}
