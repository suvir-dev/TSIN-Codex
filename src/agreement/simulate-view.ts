/** Guided practice for the real agreement steps, without using the microphone or speaker. */
import "./simulate-view.css";
import { agreementSummary } from "./summary";
import { exampleTerms, SIMULATED_ROOM, simulateAgreement } from "./simulate";
import type { SimulationStep } from "./simulate";
import type { TermsInput } from "./types";

type StageState = "pending" | "active" | "complete" | "failed";
interface Stage {
  th: string;
  en: string;
}

const STAGES: readonly Stage[] = [
  { th: "ส่งเงื่อนไขแล้ว", en: "Terms sent." },
  { th: "ตรวจว่าโทรศัพท์ของผู้ให้กู้แสดงรหัสเดียวกัน", en: "Check that the lender's phone shows the same code." },
  { th: "ลงนามเมื่อคุณเข้าใจและยอมรับเงื่อนไขทั้งหมดแล้วเท่านั้น", en: "Sign only if you understand and accept all of the terms." },
  { th: "ผู้ให้กู้ตรวจลายเซ็นและลงนามกลับ", en: "The lender checks the signature and signs back" },
  { th: "ทั้งสองโทรศัพท์มีสัญญาที่ลงนามแล้ว", en: "Both phones now hold the signed agreement." },
];

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function bilingual(th: string, en: string): HTMLElement {
  const wrapper = element("span", "practice-bilingual");
  const thai = element("span", undefined, th);
  thai.lang = "th";
  const english = element("span", undefined, en);
  english.lang = "en";
  wrapper.append(thai, english);
  return wrapper;
}

function button(th: string, en: string, className = "practice-button"): HTMLButtonElement {
  const action = element("button", className) as HTMLButtonElement;
  action.type = "button";
  action.append(bilingual(th, en));
  return action;
}

function stateText(state: StageState): { th: string; en: string } {
  if (state === "complete") return { th: "เสร็จแล้ว", en: "Done" };
  if (state === "active") return { th: "กำลังทำ", en: "In progress" };
  if (state === "failed") return { th: "ยังไม่ได้รับ", en: "Not received" };
  return { th: "รอทำขั้นตอนนี้", en: "Waiting" };
}

/** Mounts the sound-free practice flow; the same simulation function drives every step. */
export function mountSimulateView(
  container: HTMLElement,
  options: { terms?: TermsInput } = {},
): { destroy(): void } {
  const terms = options.terms ?? exampleTerms();
  const root = element("section", "practice-run");
  const title = element("h2");
  title.append(bilingual("ลองซ้อมโดยไม่ใช้เสียง", "Practice run without sound"));
  const intro = element("p", "practice-run__intro");
  intro.append(bilingual(
    "ลองดูขั้นตอนบนหน้าจอนี้ ใช้คำเดียวกับตอนตกลงจริง และไม่เปิดไมโครโฟนหรือลำโพง",
    "See each step in the same words as a real agreement. This practice does not use the microphone or speaker.",
  ));
  const summary = element("p", "practice-run__summary", `${agreementSummary(terms).th}\n${agreementSummary(terms).en}`);
  const noisyLabel = element("label", "practice-run__noisy");
  const noisy = element("input") as HTMLInputElement;
  noisy.type = "checkbox";
  noisyLabel.append(noisy, bilingual("ห้องมีเสียงดัง ลองให้พลาดแล้วส่งซ้ำ", "Noisy room: try a missed chirp and send again"));
  const timeline = element("ol", "practice-run__timeline");
  const stageNodes = STAGES.map((stage, index) => {
    const item = element("li", "practice-run__stage");
    item.dataset.state = "pending";
    const number = element("span", "practice-run__number", String(index + 1));
    const wording = element("span", "practice-run__wording");
    wording.append(bilingual(stage.th, stage.en));
    const state = element("span", "practice-run__state");
    state.setAttribute("aria-live", "polite");
    state.append(bilingual("รอทำขั้นตอนนี้", "Waiting"));
    item.append(number, wording, state);
    timeline.append(item);
    return { item, state };
  });
  const matchCode = element("p", "practice-run__match-code");
  matchCode.setAttribute("aria-live", "polite");
  const status = element("p", "practice-run__status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const retryArea = element("div", "practice-run__retry");
  retryArea.hidden = true;
  const start = button("เริ่มซ้อม", "Start practice run", "practice-button practice-button--primary");
  root.append(title, intro, summary, noisyLabel, timeline, matchCode, status, retryArea, start);
  container.replaceChildren(root);
  let destroyed = false;
  let running = false;

  const setStage = (index: number, next: StageState) => {
    const target = stageNodes[index];
    if (!target) return;
    target.item.dataset.state = next;
    const label = stateText(next);
    target.state.replaceChildren(bilingual(label.th, label.en));
  };
  const resetStages = () => {
    for (let index = 0; index < STAGES.length; index += 1) setStage(index, "pending");
    matchCode.replaceChildren();
    status.replaceChildren();
    retryArea.replaceChildren();
    retryArea.hidden = true;
    setStage(0, "active");
  };

  const run = async (retry = false) => {
    if (running || destroyed) return;
    running = true;
    start.disabled = true;
    start.hidden = true;
    resetStages();
    const noisyRoom = !retry && noisy.checked;
    let eventIndex = 0;
    const onStep = (step: SimulationStep) => {
      if (destroyed) return;
      if (eventIndex === 0) {
        setStage(0, "complete");
        setStage(1, step.ok ? "complete" : "failed");
        if (step.ok) {
          const code = /\d{3} \d{3}/.exec(step.en)?.[0];
          if (code) matchCode.replaceChildren(bilingual(`รหัสยืนยัน ${code}`, `Match code ${code}`));
          setStage(2, "active");
        }
      } else if (eventIndex === 1) {
        setStage(2, "complete");
        setStage(3, step.ok ? "complete" : "failed");
        if (step.ok) setStage(4, "active");
      } else {
        setStage(4, step.ok ? "complete" : "failed");
      }
      status.replaceChildren(bilingual(step.th, step.en));
      eventIndex += 1;
    };

    const room = noisyRoom
      ? { ...SIMULATED_ROOM, noiseAmplitude: 1, seed: 1 }
      : SIMULATED_ROOM;
    const outcome = await simulateAgreement(terms, onStep, room);
    if (!destroyed) {
      if (outcome.ok) {
        status.replaceChildren(bilingual("ตกลงกันแล้ว ทั้งสองเครื่องมีบันทึกที่ลงนามตรงกัน", "Agreed. Both phones hold the same signed record."));
      } else if (noisyRoom) {
        retryArea.hidden = false;
        retryArea.replaceChildren(
          bilingual("เสียงครั้งนี้ไปไม่ถึง ลองขยับโทรศัพท์ให้ใกล้กันแล้วส่งอีกครั้ง", "The chirp was missed. Move the phones closer, then send again."),
          button("ส่งอีกครั้ง", "Send again", "practice-button practice-button--primary"),
        );
        retryArea.querySelector("button")!.addEventListener("click", () => { void run(true); });
      } else {
        status.replaceChildren(bilingual("ซ้อมไม่สำเร็จ ลองเริ่มใหม่อีกครั้ง", "The practice run did not finish. Start again."));
        start.hidden = false;
        start.disabled = false;
      }
    }
    running = false;
  };

  start.addEventListener("click", () => { void run(); });

  return {
    destroy() {
      destroyed = true;
      container.replaceChildren();
    },
  };
}
