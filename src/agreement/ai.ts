/**
 * "Describe the loan": the lender types or speaks the deal and the server's
 * AI (POST /api/extract-terms) fills the terms form. The AI only fills the
 * form; the lender still checks every field and confirms before anything is
 * sent. Owner: lead.
 */
import { getLang, tr } from "./lang";
import { dayFromIsoDate } from "./types";
import type { Frequency, RateUnit, RepayUnit, ScheduleField, ScheduleInput } from "./schedule";
import type { Bilingual, TermsField, TermsInput } from "./types";

/** Fills the terms form; it accepts the signed terms' fields or the form's own fields. */
export type FillTerms = (values: Partial<TermsInput> | Partial<ScheduleInput>, unsure: Array<TermsField | ScheduleField>) => void;

interface ExtractResponse {
  transcript?: string;
  terms?: Partial<Record<ScheduleField, string | number>>;
  unsure?: ScheduleField[];
  error?: { code: string; message: string };
}

const RATE_UNITS: readonly RateUnit[] = ["month", "year"];
const REPAY_UNITS: readonly RepayUnit[] = ["days", "weeks", "months"];
const FREQUENCIES: readonly Frequency[] = ["daily", "weekly", "biweekly", "monthly", "once"];

const MAX_RECORDING_MS = 30_000;
const REQUEST_TIMEOUT_MS = 40_000;

/** Converts the server's answer into the form's own values (dates become days since 1970). */
export function toFormValues(terms: ExtractResponse["terms"] = {}): Partial<ScheduleInput> {
  const values: Partial<ScheduleInput> = {};
  const text = (field: ScheduleField) => (typeof terms[field] === "string" ? (terms[field] as string) : undefined);
  const number = (field: ScheduleField) => (typeof terms[field] === "number" ? (terms[field] as number) : undefined);
  const day = text("firstDueDate") ? dayFromIsoDate(text("firstDueDate")!) : null;
  if (day !== null) values.firstDueDate = day;
  if (text("lenderName")) values.lenderName = text("lenderName");
  if (text("borrowerName")) values.borrowerName = text("borrowerName");
  for (const field of ["amount", "ratePercent", "repayLength", "lateFee"] as const) {
    const value = number(field);
    if (value !== undefined) values[field] = value;
  }
  const rateUnit = text("rateUnit") as RateUnit | undefined;
  if (rateUnit && RATE_UNITS.includes(rateUnit)) values.rateUnit = rateUnit;
  const repayUnit = text("repayUnit") as RepayUnit | undefined;
  if (repayUnit && REPAY_UNITS.includes(repayUnit)) values.repayUnit = repayUnit;
  const frequency = text("frequency") as Frequency | undefined;
  if (frequency && FREQUENCIES.includes(frequency)) values.frequency = frequency;
  return values;
}

/** Sends `{ text }` or `{ audio }` to the endpoint and returns its answer, or a readable error. */
export async function requestTerms(body: object, fetcher: typeof fetch = fetch): Promise<ExtractResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetcher("/api/extract-terms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const answer = (await response.json().catch(() => ({}))) as ExtractResponse;
    if (!response.ok && !answer.error) return { error: { code: "api-error", message: `The AI request failed (${response.status}). Fill in the form by hand.` } };
    return answer;
  } catch {
    return { error: { code: "timeout", message: "Couldn't reach the AI. Check the connection, or fill in the form by hand." } };
  } finally {
    clearTimeout(timer);
  }
}

/** Text in the chosen language. */
function bi(text: Bilingual, tag = "p", className = ""): HTMLElement {
  const element = document.createElement(tag);
  element.className = `bi ${className}`.trim();
  element.lang = getLang();
  element.textContent = tr(text);
  return element;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function recordingType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]) {
    if (MediaRecorder.isTypeSupported?.(type)) return type;
  }
  return "";
}

export function mountAiPanel(container: HTMLElement, fill: FillTerms): { destroy(): void } {
  const panel = document.createElement("div");
  panel.className = "ai-panel";
  const textarea = document.createElement("textarea");
  textarea.className = "ai-text";
  textarea.rows = 3;
  textarea.maxLength = 2_000;
  textarea.placeholder = "สมชายให้สมหญิงยืม 5,000 บาท ผ่อน 3 งวด งวดละ 1,800 ทุกเดือน เริ่ม 5 ธันวาคม";
  textarea.placeholder = tr({
    th: "เช่น สมชายให้มาลียืม 5,000 บาท ดอก 2% ต่อเดือน ผ่อนทุกสัปดาห์ 10 สัปดาห์",
    en: "e.g. Somchai lends Malee 5,000 baht at 2% a month, paid weekly for 10 weeks",
  });
  textarea.setAttribute("aria-label", tr({ th: "พิมพ์รายละเอียดเงินกู้", en: "Type the loan details" }));
  const fillButton = document.createElement("button");
  fillButton.type = "button";
  fillButton.className = "button";
  fillButton.append(bi({ th: "กรอกแบบฟอร์มให้", en: "Fill in the form" }, "span"));
  const talkButton = document.createElement("button");
  talkButton.type = "button";
  talkButton.className = "talk-button";
  talkButton.append(
    Object.assign(document.createElement("span"), { className: "talk-icon", textContent: "🎤", ariaHidden: "true" }),
    bi({ th: "กดค้างไว้แล้วพูดรายละเอียด", en: "Hold and say the deal" }, "span", "talk-label"),
  );
  const typeToggle = document.createElement("details");
  typeToggle.className = "ai-type";
  const typeSummary = document.createElement("summary");
  typeSummary.textContent = tr({ th: "หรือพิมพ์แทน", en: "Or type it instead" });
  const status = document.createElement("p");
  status.className = "ai-status";
  status.setAttribute("aria-live", "polite");
  const transcript = document.createElement("p");
  transcript.className = "ai-transcript";
  typeToggle.append(typeSummary, textarea, fillButton);
  panel.append(
    bi({ th: "พูดรายละเอียดเงินกู้ แล้วระบบจะช่วยกรอกให้ คุณตรวจสอบได้ทุกช่อง", en: "Say the loan details and they're filled in for you. You can check every field." }, "p", "ai-intro"),
    talkButton,
    typeToggle,
    status,
    transcript,
    bi({ th: "เสียงหรือข้อความจะถูกส่งไปยัง OpenAI เพื่อช่วยกรอกแบบฟอร์มเท่านั้น", en: "Your recording or text is sent to OpenAI only to fill in the form." }, "p", "ai-privacy"),
  );
  container.replaceChildren(panel);

  let busy = false;
  const setStatus = (text: Bilingual | string | null, error = false) => {
    status.replaceChildren(typeof text === "string" ? text : text ? bi(text, "span") : "");
    status.classList.toggle("error", error);
  };

  async function extract(body: object): Promise<void> {
    busy = true;
    fillButton.disabled = true;
    talkButton.disabled = true;
    setStatus({ th: "กำลังให้ AI อ่านรายละเอียด…", en: "Asking the AI to read the deal…" });
    const answer = await requestTerms(body);
    busy = false;
    fillButton.disabled = false;
    talkButton.disabled = !canRecord;
    if (answer.transcript) transcript.replaceChildren(bi({ th: `ที่ได้ยิน: “${answer.transcript}”`, en: `Heard: “${answer.transcript}”` }, "span"));
    if (answer.error) {
      setStatus(answer.error.message, true);
      return;
    }
    const values = toFormValues(answer.terms);
    const unsure = answer.unsure ?? [];
    fill(values, unsure);
    setStatus(
      unsure.length > 0
        ? { th: "กรอกแล้ว ตรวจสอบช่องที่ไฮไลต์เป็นพิเศษ", en: "Filled in. Check the highlighted fields especially." }
        : { th: "กรอกแล้ว ตรวจสอบทุกช่องก่อนส่ง", en: "Filled in. Check every field before sending." },
    );
  }

  fillButton.addEventListener("click", () => {
    if (busy) return;
    const text = textarea.value.trim();
    if (!text) {
      setStatus({ th: "พิมพ์รายละเอียดก่อน หรือกดค้างเพื่อพูด", en: "Type the deal first, or hold to talk." }, true);
      return;
    }
    void extract({ text });
  });

  // Hold to talk: record while pressed, send on release.
  const mimeType = recordingType();
  const canRecord = !!mimeType && !!navigator.mediaDevices?.getUserMedia;
  if (!canRecord) {
    talkButton.disabled = true;
    talkButton.title = tr({ th: "เบราว์เซอร์นี้บันทึกเสียงไม่ได้ พิมพ์แทนได้", en: "This browser can't record. Type the deal instead." });
    typeToggle.open = true;
  }
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let pressed = false;
  let stopTimer: number | undefined;

  const stopTracks = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  };

  async function startRecording(): Promise<void> {
    pressed = true;
    if (busy || recorder) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch {
      setStatus({ th: "ใช้ไมโครโฟนไม่ได้ พิมพ์รายละเอียดแทน", en: "The microphone isn't available. Type the deal instead." }, true);
      return;
    }
    if (!pressed) {
      // Released while the permission prompt was open.
      stopTracks();
      setStatus({ th: "ไมโครโฟนพร้อมแล้ว กดค้างอีกครั้งแล้วพูด", en: "Microphone ready. Hold again and speak." });
      return;
    }
    const chunks: Blob[] = [];
    recorder = new MediaRecorder(stream, { mimeType });
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      stopTracks();
      recorder = null;
      talkButton.classList.remove("recording");
      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size < 1_000) {
        setStatus({ th: "สั้นเกินไป กดค้างไว้ระหว่างพูด", en: "Too short. Keep holding while you speak." }, true);
        return;
      }
      void blobToBase64(blob).then((data) => extract({ audio: { data, mimeType } }));
    };
    recorder.start();
    talkButton.classList.add("recording");
    setStatus({ th: "กำลังฟัง… ปล่อยเมื่อพูดจบ", en: "Listening… let go when you've finished." });
    stopTimer = window.setTimeout(() => stopRecording(), MAX_RECORDING_MS);
  }

  function stopRecording(): void {
    pressed = false;
    window.clearTimeout(stopTimer);
    if (recorder?.state === "recording") recorder.stop();
  }

  talkButton.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || talkButton.disabled) return;
    void startRecording();
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"] as const) talkButton.addEventListener(type, stopRecording);
  talkButton.addEventListener("keydown", (event) => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) {
      event.preventDefault();
      void startRecording();
    }
  });
  talkButton.addEventListener("keyup", (event) => {
    if (event.key === " " || event.key === "Enter") stopRecording();
  });
  talkButton.addEventListener("contextmenu", (event) => event.preventDefault());

  return {
    destroy() {
      stopRecording();
      stopTracks();
      container.replaceChildren();
    },
  };
}
