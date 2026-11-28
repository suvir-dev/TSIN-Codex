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
import { LIMITS, dayFromIsoDate, normaliseName, utf8Length } from "../src/agreement/types.js";

/** Confirmed in OpenAI's docs (Nov 2026): the recommended model for recorded speech. Override with OPENAI_TRANSCRIBE_MODEL. */
export const DEFAULT_TRANSCRIBE_MODEL = "gpt-transcribe";
/** Confirmed in OpenAI's docs (Nov 2026): the everyday GPT-6.2 model, with Structured Outputs. Override with OPENAI_EXTRACT_MODEL. */
export const DEFAULT_EXTRACT_MODEL = "gpt-6.2-sol";
export const TIMEOUT_MS = 30_000;
export const MAX_TEXT_CHARS = 2_000;
/** About 30 s of compressed speech, well under Vercel's request limit. */
export const MAX_AUDIO_BYTES = 3_000_000;
const AUDIO_TYPES = ["audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-m4a", "audio/aac"];

/**
 * The terms form's own fields (see src/agreement/schedule.ts): what the lender
 * says, not the computed schedule. The form works out the number of payments
 * and the amount per payment from these. Dates are "YYYY-MM-DD".
 */
export const FORM_FIELDS = [
  "lenderName",
  "borrowerName",
  "amount",
  "ratePercent",
  "rateUnit",
  "repayLength",
  "repayUnit",
  "frequency",
  "firstDueDate",
  "lateFee",
] as const;
export type FormField = (typeof FORM_FIELDS)[number];
export const RATE_UNITS = ["month", "year"] as const;
export const REPAY_UNITS = ["days", "weeks", "months"] as const;
export const FREQUENCIES = ["daily", "weekly", "biweekly", "monthly", "once"] as const;

export interface ExtractedTerms {
  lenderName?: string;
  borrowerName?: string;
  amount?: number;
  ratePercent?: number;
  rateUnit?: (typeof RATE_UNITS)[number];
  repayLength?: number;
  repayUnit?: (typeof REPAY_UNITS)[number];
  frequency?: (typeof FREQUENCIES)[number];
  firstDueDate?: string;
  lateFee?: number;
}

export type ExtractSuccess = { transcript: string; terms: ExtractedTerms; unsure: FormField[] };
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

const nullableEnum = (values: readonly string[], description: string) => ({ type: ["string", "null"], enum: [...values, null], description });

/** Structured Outputs schema: every field present, null when not said. */
export const TERMS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [...FORM_FIELDS, "unsure"],
  properties: {
    lenderName: nullable("string", "Name of the person lending the money, exactly as said."),
    borrowerName: nullable("string", "Name of the person borrowing the money, exactly as said."),
    amount: nullable("integer", "Amount lent, in whole baht."),
    ratePercent: nullable("number", "Interest rate as a percentage, per month or per year as said (see rateUnit). 0 if they said there is no interest."),
    rateUnit: nullableEnum(RATE_UNITS, "Whether ratePercent is per month or per year."),
    repayLength: nullable("integer", "How long the borrower has to repay, as a count of repayUnit."),
    repayUnit: nullableEnum(REPAY_UNITS, "Unit of repayLength."),
    frequency: nullableEnum(FREQUENCIES, "How often the borrower pays: daily, weekly, biweekly (every 2 weeks), monthly, or once (one payment at the end)."),
    firstDueDate: nullable("string", "Date of the first payment, YYYY-MM-DD."),
    lateFee: nullable("integer", "Fee per late payment in whole baht. 0 if they said there is no late fee; null if not mentioned."),
    unsure: {
      type: "array",
      description: "Fields you had to guess, compute, or that were ambiguous.",
      items: { type: "string", enum: [...FORM_FIELDS] },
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
    "Fill the form's fields, not a payment schedule: the form works out the number of payments and the amount per payment itself.",
    "Interest: \"3% ต่อเดือน\" or \"3% a month\" is ratePercent 3 with rateUnit month; \"20% ต่อปี\" is 20 per year; \"ไม่มีดอกเบี้ย\" or \"no interest\" is 0. If a rate has no unit, choose month and list rateUnit in unsure.",
    "If they give a total to repay or an amount per payment instead of a rate, you may work out the flat rate (total interest = amount × yearly rate × days / 365), but then list ratePercent in unsure.",
    "Repayment: \"ผ่อน 10 งวด ทุกสัปดาห์\" is frequency weekly, repayLength 10, repayUnit weeks. \"ยืม 3 เดือน\" is repayLength 3, repayUnit months. One payment at the end is frequency once.",
    "List every field you had to guess, compute, or that was ambiguous in unsure.",
    "Amounts are whole baht. Thai number words are numbers: ห้าพัน = 5000, หนึ่งหมื่น = 10000, สองพันห้า = 2500, แสน = 100000.",
    "\"Monthly\" or \"ทุกเดือน\" is monthly; \"weekly\" or \"ทุกสัปดาห์\" or \"ทุกอาทิตย์\" is weekly; \"ทุกวัน\" is daily; \"ทุกสองสัปดาห์\" is biweekly.",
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
export function cleanTerms(raw: unknown): { terms: ExtractedTerms; unsure: FormField[] } {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const unsure = new Set<FormField>(
    Array.isArray(value.unsure) ? value.unsure.filter((field): field is FormField => FORM_FIELDS.includes(field as FormField)) : [],
  );
  const terms: ExtractedTerms = {};
  const absent = (field: FormField) => value[field] === null || value[field] === undefined;
  for (const field of ["lenderName", "borrowerName"] as const) {
    const name = value[field];
    if (typeof name !== "string" || !normaliseName(name)) continue;
    terms[field] = normaliseName(name);
    if (utf8Length(terms[field]!) > LIMITS.nameBytes.max) unsure.add(field);
  }
  const integer = (field: "amount" | "repayLength" | "lateFee", min: number, max: number) => {
    if (absent(field)) return;
    const number = value[field];
    if (typeof number === "number" && Number.isInteger(number) && number >= min && number <= max) terms[field] = number;
    else unsure.add(field);
  };
  integer("amount", LIMITS.amount.min, LIMITS.amount.max);
  integer("repayLength", 1, 3_650);
  integer("lateFee", LIMITS.lateFee.min, LIMITS.lateFee.max);
  if (!absent("ratePercent")) {
    const rate = value.ratePercent;
    if (typeof rate === "number" && Number.isFinite(rate) && rate >= 0 && rate <= 100) terms.ratePercent = Math.round(rate * 100) / 100;
    else unsure.add("ratePercent");
  }
  const choice = <T extends string>(field: "rateUnit" | "repayUnit" | "frequency", allowed: readonly T[]): T | undefined => {
    if (absent(field)) return undefined;
    if (allowed.includes(value[field] as T)) return value[field] as T;
    unsure.add(field);
    return undefined;
  };
  const rateUnit = choice("rateUnit", RATE_UNITS);
  if (rateUnit) terms.rateUnit = rateUnit;
  const repayUnit = choice("repayUnit", REPAY_UNITS);
  if (repayUnit) terms.repayUnit = repayUnit;
  const frequency = choice("frequency", FREQUENCIES);
  if (frequency) terms.frequency = frequency;
  if (typeof value.firstDueDate === "string") {
    if (dayFromIsoDate(value.firstDueDate) !== null) terms.firstDueDate = value.firstDueDate;
    else unsure.add("firstDueDate");
  }
  return { terms, unsure: FORM_FIELDS.filter((field) => unsure.has(field)) };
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
