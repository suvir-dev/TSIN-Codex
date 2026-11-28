import { describe, expect, it, vi } from "vitest";
import { requestTerms, toFormValues } from "./ai";

describe("AI terms client", () => {
  it("turns the server's answer into form values", () => {
    expect(toFormValues({ lenderName: "สมชาย", amount: 5000, ratePercent: 2, rateUnit: "month", repayLength: 10, repayUnit: "weeks", frequency: "weekly", firstDueDate: "2026-12-05" })).toEqual({
      lenderName: "สมชาย",
      amount: 5000,
      ratePercent: 2,
      rateUnit: "month",
      repayLength: 10,
      repayUnit: "weeks",
      frequency: "weekly",
      firstDueDate: 20_792,
    });
    expect(toFormValues({ firstDueDate: "soon", amount: "5000", frequency: "hourly", rateUnit: "week" })).toEqual({});
  });

  it("posts to the endpoint and returns its answer or a readable error", async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ transcript: "t", terms: { amount: 1 }, unsure: [] }), { status: 200 }));
    expect(await requestTerms({ text: "t" }, ok)).toMatchObject({ transcript: "t", terms: { amount: 1 } });
    expect(ok).toHaveBeenCalledWith("/api/extract-terms", expect.objectContaining({ method: "POST", body: JSON.stringify({ text: "t" }) }));

    const noKey = async () => new Response(JSON.stringify({ error: { code: "no-key", message: "No key." } }), { status: 503 });
    expect(await requestTerms({ text: "t" }, noKey)).toEqual({ error: { code: "no-key", message: "No key." } });

    const broken = async () => new Response("<html>", { status: 500 });
    expect((await requestTerms({ text: "t" }, broken)).error?.message).toContain("500");

    const offline = async () => { throw new TypeError("Failed to fetch"); };
    expect((await requestTerms({ text: "t" }, offline)).error?.code).toBe("timeout");
  });
});
