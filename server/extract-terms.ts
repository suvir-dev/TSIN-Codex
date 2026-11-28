/**
 * POST /api/extract-terms: turns a spoken or typed description of a loan
 * into the terms form's fields with the OpenAI API.
 *
 * One handler, used by the Vite dev server (vite.config.ts) and by Vercel
 * (api/extract-terms.ts). It reads OPENAI_API_KEY from the server's
 * environment only; the key never reaches the browser and is never logged.
 * The AI only fills the form: nothing is sent between phones until the
 * lender checks the terms and confirms.
 */
import OpenAI, { toFile } from "openai";
import { LIMITS, TERMS_FIELDS, dayFromIsoDate, normaliseName, utf8Length } from "../src/agreement/types.js";
import type { TermsField } from "../src/agreement/types.js";

/** Confirmed in OpenAI's docs (Nov 2026): the recommended model for recorded speech. Override with OPENAI_TRANSCRIBE_MODEL. */
export const DEFAULT_TRANSCRIBE_MODEL = "gpt-transcribe";
/** Confirmed in OpenAI's docs (Nov 2026): the everyday GPT-6.2 model, with Structured Outputs. Override with OPENAI_EXTRACT_MODEL. */
export const DEFAULT_EXTRACT_MODEL = "gpt-6.2-sol";
export const TIMEOUT_MS = 30_000;
export const MAX_TEXT_CHARS = 2_000;
/** About 30 s of compressed speech, well under Vercel's request limit. */
export const MAX_AUDIO_BYTES = 3_000_000;
const AUDIO_TYPES = ["audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-m4a", "audio/aac"];

/** What the form receives. Dates are "YYYY-MM-DD". */
export interface ExtractedTerms {
  lenderName?: string;
  borrowerName?: string;
  amount?: number;
  instalments?: number;
  perInstalment?: number;
  daysBetween?: number;
  firstDueDate?: string;
  lateFee?: number;
}

export type ExtractSuccess = { transcript: string; terms: ExtractedTerms; unsure: TermsField[] };
export type ExtractErrorCode = "no-key" | "bad-request" | "no-speech" | "timeout" | "api-error";
export type ExtractFailure = { error: { code: ExtractErrorCode; message: string } };
export interface HandlerResult {
  status: number;
  body: ExtractSuccess | ExtractFailure;
}

/** The parts of the OpenAI client this handler uses, so tests can stand in for it. */
export interface OpenAIClient {
  audio: { transcriptions: { create(params: TranscriptionParams, options?: RequestOptions): Promise<{ text: string }> } };
  responses: { create(params: ResponseParams, options?: RequestOptions): Promise<{ output_text: string }> };
}
export interface TranscriptionParams {
  file: File | Awaited<ReturnType<typeof toFile>>;
  model: string;
  languages: string[];
  prompt: string;
}
export interface ResponseParams {
  model: string;
  input: Array<{ role: "developer" | "user"; content: string }>;
  text: { format: { type: "json_schema"; name: string; strict: true; schema: Record<string, unknown> } };
}
export interface RequestOptions {
  signal?: AbortSignal;
  timeout?: number;
  maxRetries?: number;
}

export interface ExtractDeps {
  env: Record<string, string | undefined>;
  now?: () => Date;
  /** Builds the client; tests pass a fake so `npm test` never calls the real API. */
  createClient?: (apiKey: string) => OpenAIClient;
}

const nullable = (type: string, description: string) => ({ type: [type, "null"], description });

/** Structured Outputs schema: every field present, null when not said. */
export const TERMS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [...TERMS_FIELDS, "unsure"],
  properties: {
    lenderName: nullable("string", "Name of the person lending the money, exactly as said."),
    borrowerName: nullable("string", "Name of the person borrowing the money, exactly as said."),
    amount: nullable("integer", "Amount lent, in whole baht."),
    instalments: nullable("integer", "Number of repayments."),
    perInstalment: nullable("integer", "Amount of each repayment, in whole baht."),
    daysBetween: nullable("integer", "Days between repayments: weekly 7, every two weeks 14, monthly 30."),
    firstDueDate: nullable("string", "Date of the first repayment, YYYY-MM-DD."),
    lateFee: nullable("integer", "Fee per late repayment in whole baht. 0 if the speaker said there is no late fee; null if not mentioned."),
    unsure: {
      type: "array",
      description: "Fields you had to guess, compute, or that were ambiguous.",
      items: { type: "string", enum: [...TERMS_FIELDS] },
    },
  },
} as const;

function bangkokDate(now: Date): { iso: string; weekday: string } {
  // Asia/Bangkok is UTC+7 all year (no daylight saving).
  const local = new Date(now.getTime() + 7 * 3_600_000);
  const weekday = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][local.getUTCDay()];
  return { iso: local.toISOString().slice(0, 10), weekday };
}

export function instructions(now: Date): string {
  const today = bangkokDate(now);
  return [
    "You fill in a loan agreement form from what a lender said or typed. The text may be Thai or English, or a mix.",
    `Today is ${today.weekday} ${today.iso} in the Asia/Bangkok timezone. Turn relative dates such as "next Friday", "พรุ่งนี้" or "end of the month" into real YYYY-MM-DD dates from today.`,
    "Extract only what was said. Never invent a value: use null for anything not mentioned.",
    "You may compute a value that follows directly from stated values (for example the amount per repayment from a stated total and number of repayments), but then list that field in unsure.",
    "List every field you had to guess, compute, or that was ambiguous in unsure.",
    "Amounts are whole baht. Thai number words are numbers: ห้าพัน = 5000, หนึ่งหมื่น = 10000, สองพันห้า = 2500, แสน = 100000.",
    "\"Monthly\" or \"ทุกเดือน\" means 30 days between repayments; \"weekly\" or \"ทุกสัปดาห์\" means 7.",
    "Keep names as spoken, in the script they were said in. Don't translate names.",
  ].join("\n");
}

function fail(status: number, code: ExtractErrorCode, message: string): HandlerResult {
  return { status, body: { error: { code, message } } };
}

function decodeBase64(data: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
  try {
    return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

type Parsed = { kind: "text"; text: string } | { kind: "audio"; bytes: Uint8Array; mimeType: string };

function parseRequest(body: unknown): Parsed | HandlerResult {
  if (!body || typeof body !== "object") return fail(400, "bad-request", "Send { text } or { audio }.");
  const { text, audio } = body as { text?: unknown; audio?: unknown };
  if (typeof text === "string") {
    const trimmed = text.trim();
    if (!trimmed) return fail(400, "bad-request", "Describe the loan first.");
    if (trimmed.length > MAX_TEXT_CHARS) return fail(400, "bad-request", `Keep the description under ${MAX_TEXT_CHARS} characters.`);
    return { kind: "text", text: trimmed };
  }
  if (audio && typeof audio === "object") {
    const { data, mimeType } = audio as { data?: unknown; mimeType?: unknown };
    const type = typeof mimeType === "string" ? mimeType.split(";")[0].trim().toLowerCase() : "";
    if (typeof data !== "string" || !AUDIO_TYPES.includes(type)) return fail(400, "bad-request", "Send the recording as base64 with an audio type.");
    const bytes = decodeBase64(data);
    if (!bytes || bytes.length === 0) return fail(400, "bad-request", "The recording couldn't be read.");
    if (bytes.length > MAX_AUDIO_BYTES) return fail(400, "bad-request", "The recording is too long. Keep it under 30 seconds.");
    return { kind: "audio", bytes, mimeType: type };
  }
  return fail(400, "bad-request", "Send { text } or { audio }.");
}

function extension(mimeType: string): string {
  return { "audio/mp4": "mp4", "audio/x-m4a": "m4a", "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/wav": "wav", "audio/aac": "aac" }[mimeType] ?? "webm";
}

/** Keeps only values the form can use; anything out of range is dropped and marked unsure. */
export function cleanTerms(raw: unknown): { terms: ExtractedTerms; unsure: TermsField[] } {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const unsure = new Set<TermsField>(
    Array.isArray(value.unsure) ? value.unsure.filter((field): field is TermsField => TERMS_FIELDS.includes(field as TermsField)) : [],
  );
  const terms: ExtractedTerms = {};
  for (const field of ["lenderName", "borrowerName"] as const) {
    const name = value[field];
    if (typeof name !== "string" || !normaliseName(name)) continue;
    terms[field] = normaliseName(name);
    if (utf8Length(terms[field]!) > LIMITS.nameBytes.max) unsure.add(field);
  }
  for (const field of ["amount", "instalments", "perInstalment", "daysBetween", "lateFee"] as const) {
    const number = value[field];
    if (number === null || number === undefined) continue;
    const { min, max } = LIMITS[field];
    if (typeof number === "number" && Number.isInteger(number) && number >= min && number <= max) terms[field] = number;
    else unsure.add(field);
  }
  if (typeof value.firstDueDate === "string") {
    if (dayFromIsoDate(value.firstDueDate) !== null) terms.firstDueDate = value.firstDueDate;
    else unsure.add("firstDueDate");
  }
  return { terms, unsure: TERMS_FIELDS.filter((field) => unsure.has(field)) };
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: string })?.name ?? "";
  return name === "AbortError" || name === "TimeoutError" || name === "APIConnectionTimeoutError" || name === "APIUserAbortError";
}

/** A short, safe message: never the raw API error, which can echo part of the key. */
function apiErrorMessage(error: unknown): string {
  const status = (error as { status?: number })?.status;
  if (status === 401 || status === 403) return "The server's OpenAI API key was rejected.";
  if (status === 429) return "The AI service is busy or out of quota. Try again shortly, or fill in the form by hand.";
  if (status === 400 || status === 404) return "The AI service didn't accept the request; check the model settings on the server.";
  return status ? `The AI service returned an error (${status}). Fill in the form by hand.` : "Couldn't reach the AI service. Fill in the form by hand.";
}

export async function handleExtractTerms(body: unknown, deps: ExtractDeps): Promise<HandlerResult> {
  const apiKey = deps.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return fail(503, "no-key", "The AI isn't set up on this server (OPENAI_API_KEY is missing). Fill in the form by hand.");
  }
  const request = parseRequest(body);
  if ("status" in request) return request;

  const client = deps.createClient ? deps.createClient(apiKey) : (new OpenAI({ apiKey, maxRetries: 1 }) as unknown as OpenAIClient);
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const options: RequestOptions = { signal: controller.signal, timeout: TIMEOUT_MS };
  try {
    let transcript: string;
    if (request.kind === "audio") {
      const file = await toFile(request.bytes, `speech.${extension(request.mimeType)}`, { type: request.mimeType });
      const result = await client.audio.transcriptions.create(
        {
          file,
          model: deps.env.OPENAI_TRANSCRIBE_MODEL?.trim() || DEFAULT_TRANSCRIBE_MODEL,
          languages: ["th", "en"],
          prompt: "A lender describing a loan between two people: names, amounts in baht, instalments, dates, late fees.",
        },
        options,
      );
      transcript = result.text.trim();
      if (!transcript) return fail(422, "no-speech", "No speech was recognised. Try again closer to the microphone, or type the deal.");
    } else {
      transcript = request.text;
    }

    const response = await client.responses.create(
      {
        model: deps.env.OPENAI_EXTRACT_MODEL?.trim() || DEFAULT_EXTRACT_MODEL,
        input: [
          { role: "developer", content: instructions(deps.now?.() ?? new Date()) },
          { role: "user", content: transcript },
        ],
        text: { format: { type: "json_schema", name: "loan_terms", strict: true, schema: TERMS_SCHEMA } },
      },
      options,
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.output_text);
    } catch {
      return fail(502, "api-error", "The AI's answer couldn't be read. Fill in the form by hand.");
    }
    return { status: 200, body: { transcript, ...cleanTerms(parsed) } };
  } catch (error) {
    if (isTimeout(error) || controller.signal.aborted) {
      return fail(504, "timeout", "The AI took too long. Try again, or fill in the form by hand.");
    }
    console.error(`extract-terms: OpenAI request failed (status ${(error as { status?: number })?.status ?? "none"})`);
    return fail(502, "api-error", apiErrorMessage(error));
  } finally {
    clearTimeout(deadline);
  }
}
