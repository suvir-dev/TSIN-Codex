import { describe, expect, it, vi } from "vitest";
import { DEFAULT_EXTRACT_MODEL, DEFAULT_TRANSCRIBE_MODEL, cleanTerms, handleExtractTerms, instructions } from "./extract-terms";
import type { OpenAIClient, ResponseParams, TranscriptionParams } from "./extract-terms";

const env = { OPENAI_API_KEY: "test-key-not-real" };
const now = () => new Date("2026-11-28T05:00:00Z"); // Saturday, 12:00 in Bangkok

const goodAnswer = {
  lenderName: "สมชาย",
  borrowerName: "Somying",
  amount: 5000,
  ratePercent: 2,
  rateUnit: "month",
  repayLength: 10,
  repayUnit: "weeks",
  frequency: "weekly",
  firstDueDate: "2026-12-05",
  lateFee: null,
  unsure: ["rateUnit"],
};

/** A stand-in for the OpenAI client that records its calls. */
function fakeClient(options: { transcript?: string; answer?: unknown; fail?: unknown } = {}) {
  const calls = { transcriptions: [] as TranscriptionParams[], responses: [] as ResponseParams[] };
  const client: OpenAIClient = {
    audio: {
      transcriptions: {
        create: async (params) => {
          calls.transcriptions.push(params);
          if (options.fail) throw options.fail;
          return { text: options.transcript ?? "ให้สมหญิงยืมห้าพันบาท" };
        },
      },
    },
    responses: {
      create: async (params) => {
        calls.responses.push(params);
        if (options.fail) throw options.fail;
        return { output_text: JSON.stringify(options.answer ?? goodAnswer) };
      },
    },
  };
  return { client, calls, createClient: vi.fn(() => client) };
}

describe("POST /api/extract-terms", () => {
  it("fills the terms from typed text, with Structured Outputs and today's Bangkok date", async () => {
    const fake = fakeClient();
    const result = await handleExtractTerms({ text: "Lend Somying 5,000 baht, 3 monthly payments of 1,800" }, { env, now, createClient: fake.createClient });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      transcript: "Lend Somying 5,000 baht, 3 monthly payments of 1,800",
      terms: { lenderName: "สมชาย", borrowerName: "Somying", amount: 5000, ratePercent: 2, rateUnit: "month", repayLength: 10, repayUnit: "weeks", frequency: "weekly", firstDueDate: "2026-12-05" },
      unsure: ["rateUnit"],
    });
    expect(fake.calls.transcriptions).toHaveLength(0);
    const request = fake.calls.responses[0];
    expect(request.model).toBe(DEFAULT_EXTRACT_MODEL);
    expect(request.text.format).toMatchObject({ type: "json_schema", strict: true, name: "loan_terms" });
    expect(request.input[0].content).toContain("Saturday 2026-11-28 in the Asia/Bangkok timezone");
    expect(request.input[0].content).toContain("Never invent a value");
    expect(request.input[0].content).toContain("ห้าพัน = 5000");
    expect(request.input[0].content).toContain("3% ต่อเดือน");
    expect(request.text.format.schema.required).toEqual(expect.arrayContaining(["ratePercent", "rateUnit", "repayLength", "repayUnit", "frequency"]));
  });

  it("transcribes a recording first and returns the transcript", async () => {
    const fake = fakeClient({ transcript: "  ให้สมหญิงยืมห้าพันบาท ผ่อนสามงวด  " });
    const audio = { data: btoa("fake webm bytes"), mimeType: "audio/webm;codecs=opus" };
    const result = await handleExtractTerms({ audio }, { env: { ...env, OPENAI_TRANSCRIBE_MODEL: "custom-transcribe" }, now, createClient: fake.createClient });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ transcript: "ให้สมหญิงยืมห้าพันบาท ผ่อนสามงวด" });
    const transcription = fake.calls.transcriptions[0];
    expect(transcription.model).toBe("custom-transcribe");
    expect(transcription.languages).toEqual(["th", "en"]);
    expect(transcription.file.name).toBe("speech.webm");
    expect(fake.calls.responses[0].input[1].content).toBe("ให้สมหญิงยืมห้าพันบาท ผ่อนสามงวด");
  });

  it("uses the documented default transcription model", async () => {
    const fake = fakeClient();
    await handleExtractTerms({ audio: { data: btoa("x"), mimeType: "audio/mp4" } }, { env, now, createClient: fake.createClient });
    expect(fake.calls.transcriptions[0].model).toBe(DEFAULT_TRANSCRIBE_MODEL);
    expect(fake.calls.transcriptions[0].file.name).toBe("speech.mp4");
  });

  it("says clearly when the API key is missing, without calling the API", async () => {
    const fake = fakeClient();
    const result = await handleExtractTerms({ text: "anything" }, { env: { OPENAI_API_KEY: " " }, createClient: fake.createClient });
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ error: { code: "no-key" } });
    expect(JSON.stringify(result.body)).toContain("Fill in the form by hand");
    expect(fake.createClient).not.toHaveBeenCalled();
  });

  it("turns an API error into a clear message that never echoes the API's own text", async () => {
    const error = Object.assign(new Error("Incorrect API key provided: test-****-real"), { status: 401 });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await handleExtractTerms({ text: "Lend 5000" }, { env, now, createClient: fakeClient({ fail: error }).createClient });
    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({ error: { code: "api-error", message: "The server's OpenAI API key was rejected." } });
    expect(JSON.stringify(result.body)).not.toContain("****");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(env.OPENAI_API_KEY);
    errorLog.mockRestore();
  });

  it("reports a timeout", async () => {
    const timeout = Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" });
    const result = await handleExtractTerms({ text: "Lend 5000" }, { env, now, createClient: fakeClient({ fail: timeout }).createClient });
    expect(result.status).toBe(504);
    expect(result.body).toMatchObject({ error: { code: "timeout" } });
  });

  it("rejects requests it can't use", async () => {
    for (const body of [null, {}, { text: "   " }, { text: "x".repeat(2_001) }, { audio: { data: "!!", mimeType: "audio/webm" } }, { audio: { data: btoa("x"), mimeType: "video/mp4" } }]) {
      const result = await handleExtractTerms(body, { env, now, createClient: fakeClient().createClient });
      expect([body, result.status]).toEqual([body, 400]);
    }
  });

  it("asks the person to try again when no speech was recognised", async () => {
    const result = await handleExtractTerms({ audio: { data: btoa("x"), mimeType: "audio/webm" } }, { env, now, createClient: fakeClient({ transcript: "  " }).createClient });
    expect(result.status).toBe(422);
  });
});

describe("cleaning the AI's answer", () => {
  it("drops out-of-range or malformed values and marks them unsure", () => {
    expect(cleanTerms({ ...goodAnswer, amount: 20_000_000, ratePercent: -1, rateUnit: "week", repayLength: 2.5, frequency: "hourly", firstDueDate: "next Friday", unsure: ["bogus", "lateFee"] })).toEqual({
      terms: { lenderName: "สมชาย", borrowerName: "Somying", repayUnit: "weeks" },
      unsure: ["amount", "ratePercent", "rateUnit", "repayLength", "frequency", "firstDueDate", "lateFee"],
    });
  });

  it("keeps 0% interest, rounds the rate to 2 decimals, and leaves unsaid fields out", () => {
    expect(cleanTerms({ amount: 1000, ratePercent: 0, rateUnit: "year", unsure: [] })).toEqual({ terms: { amount: 1000, ratePercent: 0, rateUnit: "year" }, unsure: [] });
    expect(cleanTerms({ ratePercent: 1.23456, unsure: [] }).terms.ratePercent).toBe(1.23);
  });

  it("keeps a late fee of 0 and flags names longer than 30 bytes", () => {
    const long = "ก".repeat(11);
    expect(cleanTerms({ lenderName: ` ${long} `, lateFee: 0, unsure: [] })).toEqual({ terms: { lenderName: long, lateFee: 0 }, unsure: ["lenderName"] });
  });

  it("dates relative words from Bangkok's today, even late in the UTC day", () => {
    expect(instructions(new Date("2026-11-28T20:00:00Z"))).toContain("Sunday 2026-11-29");
  });
});
