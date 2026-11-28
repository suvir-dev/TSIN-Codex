// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exampleTerms, SIMULATED_ROOM, simulateAgreement } from "./simulate";
import type { SimulationOutcome, SimulationStep } from "./simulate";
import { mountSimulateView } from "./simulate-view";
import { setLang } from "./lang";

vi.mock("./simulate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./simulate")>();
  return { ...actual, simulateAgreement: vi.fn() };
});

const successfulSteps: SimulationStep[] = [
  { ok: true, en: "Terms chirped and decoded. Both phones show match code 482 913.", th: "ส่งเงื่อนไขสำเร็จ" },
  { ok: true, en: "Borrower signed. The lender's phone checked the signature and signed back.", th: "ผู้กู้ลงนามแล้ว" },
  { ok: true, en: "Both phones agreed, with identical signed records.", th: "ทั้งสองเครื่องตกลงกันแล้ว" },
];
const successfulOutcome: SimulationOutcome = { ok: true, steps: successfulSteps, agreement: null };
const missedOutcome: SimulationOutcome = {
  ok: false,
  steps: [{ ok: false, en: "The borrower's phone didn't decode the terms.", th: "ถอดรหัสไม่ได้" }],
  agreement: null,
};

beforeEach(() => { vi.mocked(simulateAgreement).mockReset(); });
afterEach(() => {
  vi.restoreAllMocks();
  setLang("th");
});

describe("mountSimulateView", () => {
  it("shows only the chosen language", () => {
    const terms = { ...exampleTerms(1_798_000_000), lenderName: "Somchai", borrowerName: "Mali" };
    const container = document.createElement("div");
    setLang("th");
    let view = mountSimulateView(container, { terms });
    expect(container.textContent).toContain("ลองซ้อมโดยไม่ใช้เสียง");
    expect(container.textContent).not.toContain("Practice run without sound");
    view.destroy();

    setLang("en");
    view = mountSimulateView(container, { terms });
    expect(container.textContent).toContain("Practice run without sound");
    expect(container.textContent?.replaceAll("฿", "")).not.toMatch(/[\u0E00-\u0E7F]/);
    view.destroy();
  });

  it("shows the timeline in order and updates each step as simulation events arrive", async () => {
    setLang("en");
    let releaseSimulation!: () => void;
    vi.mocked(simulateAgreement).mockImplementation(async (_terms, onStep = () => {}) => {
      onStep(successfulSteps[0]);
      await new Promise<void>((resolve) => { releaseSimulation = resolve; });
      onStep(successfulSteps[1]);
      onStep(successfulSteps[2]);
      return successfulOutcome;
    });
    const container = document.createElement("div");
    const view = mountSimulateView(container, { terms: exampleTerms(1_798_000_000) });
    expect(container.querySelector(".practice-run__retry")?.hasAttribute("hidden")).toBe(true);
    const stageLabels = [...container.querySelectorAll(".practice-run__wording")].map((stage) => stage.textContent);
    expect(stageLabels).toEqual([
      expect.stringContaining("Terms sent"),
      expect.stringContaining("Check that the lender's phone shows the same code"),
      expect.stringContaining("Sign only if you understand"),
      expect.stringContaining("The lender checks the signature"),
      expect.stringContaining("Both phones now hold the signed agreement"),
    ]);

    container.querySelector<HTMLButtonElement>("button")!.click();
    await Promise.resolve();
    expect(releaseSimulation).toBeDefined();
    expect(container.querySelector(".practice-run__match-code")?.textContent).toContain("482 913");
    const stages = [...container.querySelectorAll<HTMLElement>(".practice-run__stage")];
    expect(stages.map((stage) => stage.dataset.state)).toEqual(["complete", "complete", "active", "pending", "pending"]);
    releaseSimulation();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toContain("Agreed. Both phones hold the same signed record.");
    expect(stages.map((stage) => stage.dataset.state)).toEqual(["complete", "complete", "complete", "complete", "complete"]);
    expect(container.querySelector(".practice-run__retry")?.hasAttribute("hidden")).toBe(true);
    expect(vi.mocked(simulateAgreement)).toHaveBeenCalledOnce();
    view.destroy();
  });

  it("shows a missed chirp in a noisy room and recovers with Send again", async () => {
    setLang("en");
    vi.mocked(simulateAgreement)
      .mockImplementationOnce(async (_terms, onStep = () => {}, room) => {
        onStep(missedOutcome.steps[0]);
        expect(room?.noiseAmplitude).toBe(1);
        return missedOutcome;
      })
      .mockImplementationOnce(async (_terms, onStep = () => {}, room) => {
        expect(room).toBe(SIMULATED_ROOM);
        successfulSteps.forEach(onStep);
        return successfulOutcome;
      });

    const container = document.createElement("div");
    const view = mountSimulateView(container);
    container.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
    container.querySelector<HTMLButtonElement>("button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toContain("The chirp was missed.");
    expect(container.querySelectorAll(".practice-run__stage")[1].getAttribute("data-state")).toBe("failed");
    expect(container.querySelector(".practice-run__retry")?.hasAttribute("hidden")).toBe(false);
    const retry = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Send again"));
    expect(retry).toBeDefined();
    retry!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toContain("Agreed. Both phones hold the same signed record.");
    expect(container.querySelector(".practice-run__retry")?.hasAttribute("hidden")).toBe(true);
    expect(simulateAgreement).toHaveBeenCalledTimes(2);
    view.destroy();
  });

  it("defaults to example terms and clears the screen when destroyed", () => {
    setLang("en");
    vi.mocked(simulateAgreement).mockResolvedValue(successfulOutcome);
    const container = document.createElement("div");
    const view = mountSimulateView(container);
    expect(container.textContent).toContain("Practice run without sound");
    expect(container.textContent).toContain("฿5,000");
    view.destroy();
    expect(container.childElementCount).toBe(0);
  });
});
