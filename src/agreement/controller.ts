/**
 * The agreement flow: the phone-first home screen, the lender and borrower
 * screens, and the wiring between the handshake, the sound, and the modules
 * that render, warn, edit, export, and remember. Owner: lead.
 *
 * Sound is half-duplex: this phone stops listening while it chirps, then
 * listens again. If restarting the microphone is slow (a permission prompt,
 * as on some iPhones) or fails, the phone keeps the microphone open from then
 * on and relies on the handshake ignoring its own messages.
 */
import "./controller.css";
import type { ChirpPort, ReceiverSignal, SoundSettings } from "../app/contracts";
import { describeHearing, describeUndecoded } from "../app/feedback";
import { describeBand, unlockAudio } from "../lib/audio";
import { exportRecord, keyLabel, loadOrCreateKeyPair, matchCode, newAgreementId } from "./crypto";
import { celebrate, hapticTap, keepScreenOn, playSound, speak, stopSpeaking, vibrate } from "./feedback";
import type { FeedbackEvent } from "./feedback";
import { createHandshake, signedAgreementOf, step } from "./handshake";
import { getLang, hasChosenLang, setLang, tr } from "./lang";
import type { HandshakeState, HandshakeStep, Phase } from "./handshake";
import { mountRecordChecker, mountRecordExport } from "./export";
import { downloadAgreementPdf } from "./agreement-pdf";
import { agreementSummary } from "./summary";
import { mountHistory, saveAgreement } from "./history";
import { createHoldButton } from "./hold-button";
import type { HoldButton } from "./hold-button";
import { findRedFlags } from "./red-flags";
import { renderAgreement } from "./render";
import type { FillTerms } from "./ai";
import { exampleSchedule } from "./simulate";
import { mountSimulateView } from "./simulate-view";
import { mountTermsForm } from "./terms-form";
import type { TermsForm } from "./terms-form";
import type { Bilingual, KeyPair, Lang, SignedAgreement, SignerRole, TermsInput } from "./types";

export interface AgreementAppOptions {
  port: ChirpPort;
  /** The band both phones use, from the Sound test settings. */
  soundSettings(): SoundSettings;
  /** Stops the Sound test's receiver, so this flow can use the microphone. */
  releaseMicrophone(): Promise<void>;
  /** Mounts the AI "describe the loan" panel into the lender screen, if available. */
  mountAi?(container: HTMLElement, fill: FillTerms): { destroy(): void };
}

type View = "home" | "lend" | "receive" | "record" | "history" | "check" | "simulate";

/** An earlier version remembered "keep the mic open" across visits; it's now per visit only. */
const OLD_KEEP_MIC_KEY = "chirp.keepMicOpen";
/** A restart after chirping that takes this long probably showed a permission prompt again. */
const SLOW_RESTART_MS = 1_500;
/** Pause after closing the microphone so the phone moves audio back to the loudspeaker. */
const MIC_RELEASE_MS = 350;
/**
 * An automatic reply (the lender's signature) waits this long, so the other
 * phone, which has just finished its own chirp, has its microphone back on
 * before the reply's start marker plays.
 */
const REPLY_DELAY_MS = 2_500;
/** The borrower re-sends its signature if the lender hasn't answered this long after it was sent. */
const ANSWER_WAIT_MS = 22_000;
const MAX_AUTO_RESENDS = 2;

/* ---------- small DOM helpers ---------- */

type Child = Node | string | null | undefined | false;

function h(tag: string, attrs: Record<string, string | boolean> = {}, ...children: Child[]): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false) continue;
    if (name === "class") element.className = String(value);
    else element.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children) if (child) element.append(child);
  return element;
}

/** Text in the chosen language only (see lang.ts). */
function bi(text: Bilingual, tag = "span", attrs: Record<string, string> = {}): HTMLElement {
  return h(tag, { class: `bi ${attrs.class ?? ""}`.trim(), ...omit(attrs, "class") }, tr(text));
}

/** Steps shown at the top of the lender's and borrower's screens. */
const STEPS: Record<SignerRole, Bilingual[]> = {
  lender: [
    { th: "กรอกข้อมูล", en: "Fill in" },
    { th: "ส่งด้วยเสียง", en: "Send" },
    { th: "รอผู้กู้ลงนาม", en: "Borrower signs" },
    { th: "เสร็จ", en: "Done" },
  ],
  borrower: [
    { th: "ฟัง", en: "Listen" },
    { th: "ตรวจสอบ", en: "Check" },
    { th: "ลงนาม", en: "Sign" },
    { th: "เสร็จ", en: "Done" },
  ],
};

function stepIndex(role: SignerRole, phase: Phase): number {
  if (phase === "agreed") return 3;
  if (role === "lender") return phase === "draft" ? 0 : 1 + (phase === "terms-sent" ? 1 : 0);
  return { "waiting-for-terms": 0, review: 1, "waiting-for-lender": 2 }[phase as "review"] ?? 0;
}

function omit(attrs: Record<string, string>, key: string): Record<string, string> {
  const copy = { ...attrs };
  delete copy[key];
  return copy;
}

function button(text: Bilingual, onClick: () => void, className = "button"): HTMLButtonElement {
  const element = bi(text, "button", { class: className, type: "button" }) as HTMLButtonElement;
  element.addEventListener("click", () => {
    unlockAudio();
    onClick();
  });
  return element;
}

/** Calls a module that might not be ready, without breaking the flow. */
function safely<T>(action: () => T, fallback: T): T {
  try {
    return action();
  } catch (error) {
    console.warn(error);
    return fallback;
  }
}

function feedbackFor(event: FeedbackEvent, quiet: boolean): void {
  safely(() => vibrate(event), undefined);
  if (!quiet) safely(() => playSound(event), undefined);
}

const T = {
  lend: { th: "ให้ยืมเงิน", en: "Lend money" },
  receive: { th: "รับสัญญา", en: "Receive an agreement" },
  history: { th: "สัญญาของฉัน", en: "My agreements" },
  check: { th: "ตรวจสอบบันทึก", en: "Check a record" },
  simulate: { th: "ลองซ้อมโดยไม่ใช้เสียง", en: "Practice run without sound" },
  back: { th: "กลับ", en: "Back" },
  startOver: { th: "เริ่มใหม่", en: "Start over" },
  sendAgain: { th: "ส่งอีกครั้ง", en: "Send again" },
  sendToBorrower: { th: "ส่งให้ผู้กู้", en: "Send to borrower" },
  sign: { th: "ลงนาม", en: "Sign" },
  agreed: { th: "ตกลงกันแล้ว", en: "Agreed" },
  done: { th: "เสร็จสิ้น", en: "Done" },
};

/* ---------- the app ---------- */

export function mountAgreementApp(root: HTMLElement, options: AgreementAppOptions): { destroy(): void } {
  const { port } = options;
  const keys: KeyPair = loadOrCreateKeyPair();
  let view: View = "home";
  let handshake: HandshakeState | null = null;
  let listening = false;
  let micBusy = false;
  // Keep the mic open while chirping only if restarting it re-prompts. Chirping
  // with the mic open is quiet on phones (call-style audio, or the earpiece), so
  // this is a last resort, decided per visit.
  let keepMicOpen = false;
  try {
    localStorage.removeItem(OLD_KEEP_MIC_KEY);
  } catch {
    /* Nothing to clean up. */
  }
  let sending = false;
  let sendQueue: Promise<void> = Promise.resolve();
  let notice: Bilingual | null = null;
  let error: Bilingual | null = null;
  let signalLine: Bilingual | string | null = null;
  let tapToSend: Uint8Array | null = null;
  let tapToListen = false;
  let releaseWakeLock: (() => void) | null = null;
  let openedRecord: SignedAgreement | null = null;
  let cleanups: Array<() => void> = [];
  // Lender draft
  let form: TermsForm | null = null;
  let draft: TermsInput | null = null;
  let sendHold: HoldButton | null = null;

  root.classList.add("agreement-app");
  const header = h("div", { class: "agreement-header" });
  const screen = h("div", { class: "agreement-screen" });
  root.replaceChildren(header, screen);

  /* ----- sound ----- */

  function settings(): SoundSettings {
    return options.soundSettings();
  }

  /** `restart` is true when listening again right after this phone chirped. */
  async function startListening(restart = false): Promise<boolean> {
    if (listening || micBusy) return listening;
    micBusy = true;
    tapToListen = false;
    update();
    const started = performance.now();
    try {
      await options.releaseMicrophone();
      await port.startReceive(
        {
          onMessage: () => {},
          onData: (bytes) => apply(step(requireHandshake(), { type: "heard", bytes }), { automatic: true }),
          onStatus: (state, detail) => {
            if (state === "error") {
              listening = false;
              error = { th: "ไมโครโฟนมีปัญหา", en: detail ?? "The microphone stopped." };
              update();
            }
          },
          onSignal: (signal) => showSignal(signal),
        },
        settings(),
      );
      listening = true;
      error = null;
      if (restart && performance.now() - started > SLOW_RESTART_MS) {
        // Restarting showed a permission prompt again: don't ask after every chirp.
        // (The first start always prompts, so only restarts count.)
        keepMicOpen = true;
      }
    } catch (failure) {
      listening = false;
      error = {
        th: "เริ่มฟังไม่ได้ ตรวจสอบสิทธิ์การใช้ไมโครโฟนแล้วลองอีกครั้ง",
        en: failure instanceof Error ? failure.message : "The microphone couldn't start.",
      };
    } finally {
      micBusy = false;
      update();
    }
    return listening;
  }

  async function stopListening(): Promise<void> {
    if (!listening) return;
    listening = false;
    signalLine = null;
    await port.stopReceive().catch(() => undefined);
  }

  /** Chirps one message, in order with any others. */
  /** Chirps one message, in order with any others; `delayMs` first gives the other phone time to listen. */
  function chirp(bytes: Uint8Array, delayMs = 0): Promise<void> {
    sendQueue = sendQueue
      .then(() => (delayMs > 0 ? new Promise<void>((resolve) => window.setTimeout(resolve, delayMs)) : undefined))
      .then(() => chirpNow(bytes))
      .catch(() => undefined);
    return sendQueue;
  }

  async function chirpNow(bytes: Uint8Array): Promise<void> {
    if (import.meta.env.DEV) debugLastSent = bytes;
    const resume = listening && !keepMicOpen;
    if (resume) {
      await stopListening();
      await new Promise((resolve) => window.setTimeout(resolve, MIC_RELEASE_MS));
    }
    if (import.meta.env.DEV) debugMicOpenDuringSend = listening;
    sending = true;
    tapToSend = null;
    update();
    try {
      await port.sendBytes(bytes, settings(), (airtimeMs) => startProgress(airtimeMs));
    } catch (failure) {
      tapToSend = bytes;
      error = {
        th: "เล่นเสียงไม่ได้ แตะ ส่ง เพื่อลองอีกครั้ง",
        en: failure instanceof Error ? failure.message : "The sound couldn't play. Tap Send to try again.",
      };
    } finally {
      sending = false;
      stopProgress();
      update();
    }
    if (resume && wantsMicrophone()) {
      const ok = await startListening(true);
      if (!ok) {
        // Needs a tap to restart (some phones); never fall back to chirping with the mic open.
        tapToListen = true;
        update();
      }
    }
  }

  /** Whether the current step needs this phone to hear the other one. */
  function wantsMicrophone(): boolean {
    const phase = handshake?.phase;
    return phase === "terms-sent" || phase === "waiting-for-terms" || phase === "waiting-for-lender" || (phase === "agreed" && handshake?.role === "lender");
  }

  function showSignal(signal: ReceiverSignal): void {
    hearingSound = signal.kind === "hearing";
    if (signal.kind === "hearing") signalLine = describeHearing(signal.snrDb, signal.chirpLike, describeBand(settings().bandStartHz));
    else if (signal.kind === "undecoded") {
      const text = describeUndecoded(signal, describeBand(settings().bandStartHz), settings().bandStartHz);
      signalLine = `${text.title}. ${text.detail}`;
    }
    else signalLine = null;
    updateSignal();
  }

  /* ----- handshake ----- */

  function requireHandshake(): HandshakeState {
    if (!handshake) throw new Error("No handshake in progress.");
    return handshake;
  }

  /* ----- borrower: re-send the signature if the lender's answer doesn't arrive ----- */

  let hearingSound = false;
  let answerTimer: number | undefined;
  let autoResends = 0;

  function clearAnswerWait(): void {
    window.clearTimeout(answerTimer);
    answerTimer = undefined;
  }

  /** After the borrower's signature has been chirped, wait for the lender; re-send if nothing comes. */
  function waitForAnswer(delayMs = ANSWER_WAIT_MS): void {
    clearAnswerWait();
    answerTimer = window.setTimeout(() => {
      const state = handshake;
      if (!state || state.phase !== "waiting-for-lender" || !state.lastSent) return;
      // Never talk over the other phone: try again shortly if sound is arriving or this phone is busy.
      if (hearingSound || sending) {
        waitForAnswer(5_000);
        return;
      }
      if (autoResends >= MAX_AUTO_RESENDS) {
        notice = { th: "ยังไม่ได้ยินโทรศัพท์ของผู้ให้กู้ วางโทรศัพท์ให้ใกล้กันแล้วแตะ ส่งอีกครั้ง", en: "Still no answer from the lender's phone. Hold the phones closer, then tap Send again." };
        update();
        return;
      }
      autoResends += 1;
      notice = { th: "ยังไม่ได้ยินผู้ให้กู้ จึงส่งลายเซ็นของคุณอีกครั้งโดยอัตโนมัติ", en: "No answer from the lender yet, so this phone is sending your signature again." };
      void chirp(state.lastSent).then(() => waitForAnswer());
      update();
    }, delayMs);
  }

  function begin(role: SignerRole): void {
    handshake = createHandshake(role, keys);
    notice = null;
    error = null;
    if (!releaseWakeLock) {
      void safely(() => keepScreenOn(), Promise.resolve(() => {})).then((release) => {
        releaseWakeLock = release;
      }).catch(() => undefined);
    }
  }

  /** `automatic`: the step came from something heard, so any reply waits for the other phone to listen. */
  function apply(result: HandshakeStep, { automatic = false } = {}): void {
    const before: Phase | undefined = handshake?.phase;
    handshake = result.state;
    // A new step makes older notices stale.
    if (before !== handshake.phase) notice = null;
    if (result.notices.length > 0) notice = result.notices[result.notices.length - 1];
    for (const message of result.send) void chirp(message, automatic ? REPLY_DELAY_MS : 0);
    if (handshake.phase !== "waiting-for-lender") clearAnswerWait();
    // A chirp is queued right now: keep effect sounds out of its way.
    if (before !== handshake.phase) onPhaseChange(handshake.phase, sending || result.send.length > 0);
    update();
  }

  function onPhaseChange(phase: Phase, chirping: boolean): void {
    if (phase === "review") feedbackFor("received", chirping);
    if (phase === "waiting-for-lender") feedbackFor("signed", chirping);
    if (phase === "mismatch") {
      feedbackFor("error", chirping);
      void stopListening();
    }
    if (phase === "agreed") {
      const agreement = handshake && signedAgreementOf(handshake);
      const role = handshake?.role;
      if (agreement && role) safely(() => saveAgreement(agreement, role), undefined);
      // Confirm once this phone has finished chirping (the lender still sends its
      // signature), so the sound is heard and nobody moves the phones away mid-chirp.
      void sendQueue.then(async () => {
        // The borrower is done; the lender keeps listening in case the borrower missed its signature.
        if (role === "borrower") await stopListening();
        if (agreement && handshake?.phase === "agreed") {
          confirmAgreed();
          showSuccess(agreement);
        }
        update();
      });
    }
  }

  /** Chime, vibration where the phone has it, and an attempt at the iPhone haptic. */
  function confirmAgreed(): void {
    safely(() => celebrate(), undefined);
  }

  /* ----- full-screen success panel ----- */

  let successPanel: HTMLElement | null = null;

  function closeSuccess(): void {
    successPanel?.remove();
    successPanel = null;
  }

  function downloadRecord(agreement: SignedAgreement): void {
    void downloadAgreementPdf(agreement).catch((failure) => {
      error = { th: "สร้างไฟล์ PDF ไม่ได้ ลองอีกครั้ง", en: failure instanceof Error ? failure.message : "The PDF couldn't be made. Try again." };
      update();
    });
  }

  function showSuccess(agreement: SignedAgreement): void {
    closeSuccess();
    const code = matchCode(agreement.termsBytes);
    const done = button({ th: "เสร็จ", en: "Done" }, () => {
      safely(() => hapticTap(), undefined);
      closeSuccess();
    }, "success-button primary");
    successPanel = h("div", { class: "success-panel", role: "dialog", "aria-modal": "true", "aria-labelledby": "success-title" },
      h("div", { class: "success-content" },
        h("div", { class: "success-tick", "aria-hidden": "true" }, "✓"),
        h("h2", { id: "success-title", class: "success-title" }, bi(T.agreed)),
        bi(agreementSummary(agreement.terms), "p", { class: "success-summary" }),
        bi({ th: `รหัสยืนยัน ${code}`, en: `Match code ${code}` }, "p", { class: "success-code" }),
        bi(handshake?.role === "lender"
          ? { th: "ตรวจดูว่าโทรศัพท์ของผู้กู้ขึ้นว่า ตกลงกันแล้ว ด้วย ถ้ายังไม่ขึ้น ให้เปิดหน้านี้ไว้ โทรศัพท์เครื่องนี้จะตอบกลับให้อัตโนมัติ", en: "Check that the borrower's phone also shows Agreed. If it doesn't, keep this screen open: this phone answers again automatically." }
          : { th: "ทั้งสองโทรศัพท์มีสัญญาที่ลงนามแล้ว", en: "Both phones now hold the signed agreement." }, "p", { class: "success-note" }),
        h("div", { class: "success-actions" },
          button({ th: "ดาวน์โหลดสัญญา", en: "Download" }, () => downloadRecord(agreement), "success-button"),
          button({ th: "แสดง QR", en: "Show QR" }, () => {
            closeSuccess();
            screen.querySelector('[data-slot="export"]')?.scrollIntoView({ behavior: "smooth", block: "center" });
          }, "success-button"),
          button({ th: "สัญญาของฉัน", en: "My agreements" }, () => {
            closeSuccess();
            go("history");
          }, "success-button"),
          done)));
    successPanel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeSuccess();
    });
    document.body.append(successPanel);
    done.focus();
  }

  function sendTerms(): void {
    if (!form || !handshake) return;
    const input = form.value();
    if (!input) return;
    const terms = { ...input, agreementId: newAgreementId(), createdAt: Math.floor(Date.now() / 1000) };
    try {
      apply(step(handshake, { type: "send-terms", terms }));
    } catch (failure) {
      error = { th: "ส่งเงื่อนไขไม่ได้", en: failure instanceof Error ? failure.message : "The terms couldn't be sent." };
      update();
      return;
    }
    form.setDisabled(true);
    // Listen for the borrower's signature once the terms have been chirped.
    void sendQueue.then(async () => {
      if (!wantsMicrophone() || listening) return;
      if (!(await startListening())) {
        tapToListen = true;
        update();
      }
    });
  }

  function leave(): void {
    closeSuccess();
    clearAnswerWait();
    autoResends = 0;
    for (const cleanup of cleanups) cleanup();
    cleanups = [];
    form = null;
    draft = null;
    sendHold = null;
    handshake = null;
    notice = null;
    error = null;
    signalLine = null;
    tapToSend = null;
    tapToListen = false;
    safely(() => stopSpeaking(), undefined);
    void stopListening();
    releaseWakeLock?.();
    releaseWakeLock = null;
  }

  function go(next: View): void {
    leave();
    view = next;
    render();
  }

  /* ----- progress ----- */

  let progressBar: HTMLElement | null = null;
  function startProgress(airtimeMs: number): void {
    if (!progressBar) return;
    progressBar.hidden = false;
    progressBar.style.setProperty("--airtime", `${airtimeMs}ms`);
    progressBar.classList.remove("running");
    void progressBar.offsetWidth;
    progressBar.classList.add("running");
    progressBar.querySelector(".airtime-seconds")!.textContent = `${Math.round(airtimeMs / 1000)} s`;
  }
  function stopProgress(): void {
    if (!progressBar) return;
    progressBar.classList.remove("running");
    progressBar.hidden = true;
  }

  /* ----- rendering ----- */

  function renderHeader(): void {
    if (view !== "home") {
      header.replaceChildren(button(T.back, () => go("home"), "link-button back-button"));
      return;
    }
    const lang = getLang();
    const choice = (code: Lang, label: string) => {
      const option = h("button", { type: "button", class: "lang-option", "aria-pressed": String(lang === code), lang: code }, label);
      option.addEventListener("click", () => {
        setLang(code);
        render();
      });
      return option;
    };
    header.replaceChildren(h("div", { class: "lang-switch", role: "group", "aria-label": lang === "th" ? "ภาษา" : "Language" },
      choice("th", "ไทย"), choice("en", "English")));
  }

  /** First launch: choose Thai or English. */
  function renderLanguageChoice(): void {
    header.replaceChildren();
    const option = (code: Lang, label: string, hint: string) => {
      const choose = h("button", { type: "button", class: "lang-choice", lang: code }, h("span", { class: "lang-choice-label" }, label), h("span", { class: "lang-choice-hint" }, hint));
      choose.addEventListener("click", () => {
        unlockAudio();
        setLang(code);
        render();
      });
      return choose;
    };
    screen.replaceChildren(h("section", { class: "lang-screen" },
      h("div", { class: "brand-hero", "aria-hidden": "true" }, "🤝"),
      h("h1", { class: "lang-title" }, "เลือกภาษา · Choose a language"),
      option("th", "ภาษาไทย", "ใช้ภาษาไทย"),
      option("en", "English", "Use English")));
  }

  function render(): void {
    if (!hasChosenLang()) {
      renderLanguageChoice();
      return;
    }
    renderHeader();
    progressBar = null;
    screen.replaceChildren();
    if (view === "home") renderHome();
    else if (view === "lend") renderLend();
    else if (view === "receive") renderReceive();
    else if (view === "record") renderRecord();
    else if (view === "history") renderModule(T.history, (container) => mountHistory(container, {
      onOpen: (agreement) => {
        openedRecord = agreement;
        go("record");
      },
    }));
    else if (view === "check") renderModule(T.check, (container) => mountRecordChecker(container));
    else if (view === "simulate") renderSimulate();
    update();
  }

  function renderHome(): void {
    const card = (kind: "lend" | "receive", icon: string, title: Bilingual, hint: Bilingual, target: View) => {
      const element = h("button", { type: "button", class: `home-card ${kind}` },
        h("span", { class: "home-card-icon", "aria-hidden": "true" }, icon),
        h("span", { class: "home-card-text" }, bi(title, "span", { class: "home-card-title" }), bi(hint, "span", { class: "home-card-hint" })),
        h("span", { class: "home-card-arrow", "aria-hidden": "true" }, "›"));
      element.addEventListener("click", () => {
        unlockAudio();
        go(target);
      });
      return element;
    };
    const row = (icon: string, title: Bilingual, target: View) => {
      const element = h("button", { type: "button", class: "home-row" },
        h("span", { class: "home-row-icon", "aria-hidden": "true" }, icon), bi(title), h("span", { class: "home-card-arrow", "aria-hidden": "true" }, "›"));
      element.addEventListener("click", () => go(target));
      return element;
    };
    const how = [
      { th: "ผู้ให้กู้กรอกเงื่อนไข", en: "The lender fills in the loan" },
      { th: "โทรศัพท์ส่งให้กันด้วยเสียง", en: "The phones pass it on by sound" },
      { th: "ทั้งสองฝ่ายลงนาม เก็บสัญญาไว้คนละฉบับ", en: "Both sign, and both keep a copy" },
    ];
    screen.append(
      h("div", { class: "home-hero" },
        h("h1", { class: "home-title" }, bi({ th: "สัญญากู้ยืมเงิน ง่าย ชัดเจน", en: "Simple, clear loan agreements" }))),
      h("div", { class: "home-actions" },
        card("lend", "💸", T.lend, { th: "กรอกเงื่อนไข แล้วส่งให้ผู้กู้", en: "Fill in the loan and send it" }, "lend"),
        card("receive", "📲", T.receive, { th: "ฟังเงื่อนไข ตรวจสอบ แล้วลงนาม", en: "Listen, check and sign" }, "receive")),
      h("ol", { class: "home-how" }, ...how.map((step) => bi(step, "li"))),
      h("div", { class: "home-rows" },
        row("📒", T.history, "history"),
        row("✅", T.check, "check"),
        row("🎧", T.simulate, "simulate")),
      h("p", { class: "this-phone", title: "The first 4 bytes of this phone's signing key" },
        bi({ th: "รหัสโทรศัพท์เครื่องนี้", en: "This phone" }), " ", h("code", {}, keyLabel(keys.publicKey))),
    );
  }

  function stepBar(role: SignerRole): HTMLElement {
    return h("ol", { class: "step-bar", "data-slot": "steps", "aria-label": tr({ th: "ขั้นตอน", en: "Steps" }) },
      ...STEPS[role].map((label, i) => h("li", { "data-step": String(i) }, h("span", { class: "step-dot", "aria-hidden": "true" }, String(i + 1)), bi(label))));
  }

  /** Shared parts of an active handshake screen. */
  function statusArea(): HTMLElement {
    progressBar = h("div", { class: "airtime", hidden: true, role: "progressbar", "aria-label": "Sending" },
      h("span", { class: "airtime-fill" }), h("span", { class: "airtime-seconds" }));
    return h("div", { class: "handshake-status" },
      h("div", { class: "listen-wave", hidden: true, "aria-hidden": "true" }, ...Array.from({ length: 9 }, () => h("span"))),
      h("p", { class: "status-line", "data-slot": "status", "aria-live": "polite" }),
      progressBar,
      h("p", { class: "signal-line", "data-slot": "signal", "aria-live": "polite" }),
      h("p", { class: "notice-line", "data-slot": "notice", role: "status" }),
      h("p", { class: "error-line", "data-slot": "error", role: "alert" }),
      h("div", { class: "status-actions", "data-slot": "actions" }));
  }

  function renderLend(): void {
    begin("lender");
    const formSlot = h("div", { class: "terms-form-slot" });
    const aiSlot = h("div", { class: "ai-slot" });
    const flags = h("div", { class: "red-flags", "data-slot": "flags", "aria-live": "polite" });
    sendHold = createHoldButton({
      label: T.sendToBorrower,
      onPress: () => unlockAudio(),
      onConfirm: () => sendTerms(),
    });
    sendHold.setDisabled(true);
    const draftSection = h("section", { class: "step-card", "data-slot": "draft" },
      aiSlot,
      button({ th: "ใช้ตัวอย่าง", en: "Try an example" }, () => form?.fill(exampleSchedule()), "button small example-button"),
      formSlot,
      flags,
      h("p", { class: "mic-note" }, bi({
        th: "หลังจากส่ง โทรศัพท์จะฟังลายเซ็นของผู้กู้ จึงจะขอใช้ไมโครโฟน",
        en: "After sending, this phone listens for the borrower's signature, so it will ask to use the microphone.",
      })),
      sendHold.element,
    );
    screen.append(
      h("h1", { class: "agreement-title" }, bi(T.lend)),
      stepBar("lender"),
      draftSection,
      h("section", { class: "step-card", "data-slot": "sent", hidden: true },
        h("h2", {}, bi({ th: "ให้ผู้กู้ตรวจสอบและลงนาม", en: "Now the borrower checks and signs" })),
        matchCodeBlock({ th: "ถามผู้กู้ว่าโทรศัพท์แสดงรหัสเดียวกันหรือไม่", en: "Ask the borrower: does their phone show the same code?" }),
        statusArea()),
      agreedBlock(),
      mismatchBlock(),
    );
    form = safely(() => mountTermsForm(formSlot, {
      onChange: (terms) => {
        draft = terms;
        updateDraft();
      },
      onSubmit: () => sendHold?.element.focus(),
    }), null);
    if (!form) formSlot.append(h("p", { class: "error-line" }, "The terms form isn't available yet."));
    cleanups.push(() => safely(() => form?.destroy(), undefined));
    const ai = safely(() => options.mountAi?.(aiSlot, (values, unsure) => form?.fill(values, unsure)), undefined);
    if (ai) cleanups.push(() => ai.destroy());
    updateDraft();
  }

  function updateDraft(): void {
    const flags = screen.querySelector<HTMLElement>('[data-slot="flags"]');
    sendHold?.setDisabled(!draft || handshake?.phase !== "draft");
    if (!flags) return;
    flags.replaceChildren();
    if (!draft) return;
    // The form's own summary card shows the totals and the real yearly cost.
    const terms = draft;
    for (const flag of safely(() => findRedFlags(terms, Math.floor(Date.now() / 1000)), [])) {
      flags.append(bi(flag, "p", { class: "red-flag" }));
    }
  }

  function renderReceive(): void {
    begin("borrower");
    screen.append(
      h("h1", { class: "agreement-title" }, bi(T.receive)),
      stepBar("borrower"),
      h("section", { class: "step-card", "data-slot": "listen-intro" },
        h("h2", {}, bi({ th: "ฟังโทรศัพท์ของผู้ให้กู้", en: "Listen for the lender's phone" })),
        h("p", {}, bi({
          th: "Chirp ใช้ไมโครโฟนเพื่อฟังเงื่อนไขที่โทรศัพท์ของผู้ให้กู้ส่งมาเป็นเสียง เสียงถูกประมวลผลบนเครื่องนี้เท่านั้น ไม่ได้อัปโหลด และจะฟังเฉพาะตอนเปิดหน้านี้",
          en: "Chirp uses the microphone to hear the terms the lender's phone sends as sound. The sound is processed on this phone only, never uploaded, and only while this screen is open.",
        })),
        h("p", { class: "tip" }, bi({ th: "วางโทรศัพท์ห่างกันประมาณ 30–50 ซม. และเปิดเสียงให้ดัง", en: "Hold the phones about 30–50 cm apart, with the volume up." })),
        button({ th: "เริ่มฟัง", en: "Start listening" }, () => void startListening(), "button primary")),
      h("section", { class: "step-card", "data-slot": "review", hidden: true },
        h("h2", {}, bi({ th: "ตรวจสอบสัญญา", en: "Check the agreement" })),
        matchCodeBlock({ th: "ตรวจว่าโทรศัพท์ของผู้ให้กู้แสดงรหัสเดียวกัน", en: "Check that the lender's phone shows the same code." }),
        h("div", { class: "red-flags", "data-slot": "review-flags" }),
        agreementText("review-text"),
        h("p", { class: "mic-note" }, bi({ th: "ลงนามเมื่อคุณเข้าใจและยอมรับเงื่อนไขทั้งหมดแล้วเท่านั้น", en: "Sign only if you understand and accept all of the terms." })),
        createHoldButton({
          label: T.sign,
          onPress: () => unlockAudio(),
          // The iPhone haptic only fires inside a real tap, so play it as the finger lifts.
          onRelease: () => safely(() => hapticTap(), undefined),
          onConfirm: () => {
            if (!handshake) return;
            apply(step(handshake, { type: "sign" }));
            autoResends = 0;
            // Once the signature has been chirped, wait for the lender's answer and re-send if it doesn't come.
            void sendQueue.then(() => waitForAnswer());
          },
        }).element),
      h("section", { class: "step-card", "data-slot": "listening" }, statusArea()),
      agreedBlock(),
      mismatchBlock(),
    );
  }

  function matchCodeBlock(hint: Bilingual): HTMLElement {
    return h("div", { class: "match-code-block" },
      bi({ th: "รหัสยืนยัน", en: "Match code" }, "p", { class: "match-code-label" }),
      h("p", { class: "match-code", "data-slot": "match-code" }, "--- ---"),
      bi(hint, "p", { class: "match-code-hint" }));
  }

  /** Thai / English tabs over the rendered agreement, with read-aloud. */
  function agreementText(slot: string): HTMLElement {
    let lang: Lang = getLang();
    const pre = h("pre", { class: "agreement-text", "data-slot": slot, lang, tabindex: "0" });
    const tabs = h("div", { class: "lang-tabs", role: "group", "aria-label": "Language" });
    const speakStatus = h("p", { class: "speak-status", "aria-live": "polite" });
    const select = (next: Lang) => {
      lang = next;
      pre.dataset.lang = next;
      pre.lang = next;
      for (const tab of tabs.querySelectorAll<HTMLButtonElement>("button[data-lang]")) tab.setAttribute("aria-pressed", String(tab.dataset.lang === next));
      fillAgreementText();
    };
    for (const [code, label] of [["th", "ไทย"], ["en", "English"]] as const) {
      const tab = h("button", { type: "button", class: "lang-tab", "data-lang": code, "aria-pressed": String(code === lang) }, label);
      tab.addEventListener("click", () => select(code));
      tabs.append(tab);
    }
    // Read aloud, with Pause / Resume and Stop while it reads.
    type Reading = "idle" | "speaking" | "paused";
    let reading: Reading = "idle";
    const synth = () => (typeof window !== "undefined" ? window.speechSynthesis : undefined);
    const controls = h("div", { class: "read-controls" });
    const setReading = (next: Reading) => {
      reading = next;
      controls.replaceChildren(...(next === "idle"
        ? [readAloud]
        : [next === "speaking" ? pause : resume, stop]));
    };
    const readAloud = button({ th: "🔊 อ่านออกเสียง", en: "🔊 Read aloud" }, () => {
      if (sending || reading !== "idle") return;
      speakStatus.textContent = "";
      setReading("speaking");
      void safely(() => speak(pre.textContent ?? "", lang), Promise.resolve({ ok: false })).then((result) => {
        if (!result.ok) speakStatus.textContent = result.problem ? tr(result.problem) : tr({ th: "อ่านออกเสียงไม่ได้บนโทรศัพท์นี้", en: "Read aloud isn't available on this phone." });
        setReading("idle");
      });
    }, "button small read-button");
    const pause = button({ th: "⏸ หยุดชั่วคราว", en: "⏸ Pause" }, () => {
      synth()?.pause();
      setReading("paused");
      // Some phones (many Android browsers) ignore pause; stop instead so it really goes quiet.
      window.setTimeout(() => {
        if (reading === "paused" && synth() && !synth()!.paused) {
          safely(() => stopSpeaking(), undefined);
          setReading("idle");
          speakStatus.textContent = tr({ th: "โทรศัพท์นี้หยุดชั่วคราวไม่ได้ จึงหยุดอ่านแล้ว แตะ อ่านออกเสียง เพื่อเริ่มใหม่", en: "This phone can't pause, so reading stopped. Tap Read aloud to start again." });
        }
      }, 300);
    }, "button small read-button");
    const resume = button({ th: "▶ อ่านต่อ", en: "▶ Resume" }, () => {
      synth()?.resume();
      setReading("speaking");
    }, "button small read-button");
    const stop = button({ th: "⏹ หยุด", en: "⏹ Stop" }, () => {
      safely(() => stopSpeaking(), undefined);
      setReading("idle");
    }, "button small read-button");
    setReading("idle");
    pre.dataset.lang = lang;
    return h("div", { class: "agreement-text-block" }, h("div", { class: "agreement-text-bar" }, tabs, controls), pre, speakStatus);
  }

  function fillAgreementText(): void {
    const state = handshake ?? null;
    const terms = openedRecord?.terms ?? state?.terms;
    const code = openedRecord ? matchCode(openedRecord.termsBytes) : state?.matchCode;
    if (!terms || !code) return;
    const text = safely(() => renderAgreement(terms, code), null);
    for (const pre of screen.querySelectorAll<HTMLElement>("pre.agreement-text")) {
      const lang = (pre.dataset.lang as Lang) ?? "th";
      pre.textContent = text ? text[lang] : `${terms.lenderName} → ${terms.borrowerName}: ฿${terms.amount}`;
    }
  }

  function agreedBlock(): HTMLElement {
    return h("section", { class: "step-card agreed-card", "data-slot": "agreed", hidden: true },
      h("p", { class: "agreed-badge" }, "✓ ", bi(T.agreed)),
      bi({ th: "โทรศัพท์ทั้งสองเครื่องมีเงื่อนไขและลายเซ็นที่ถูกต้องของทั้งสองฝ่ายแล้ว", en: "Both phones hold the terms and both valid signatures." }, "p"),
      h("dl", { class: "key-labels", "data-slot": "key-labels" }),
      h("p", { class: "notice-line", "data-slot": "notice", role: "status" }),
      agreementText("agreed-text"),
      h("div", { class: "export-slot", "data-slot": "export" }),
      h("p", { class: "status-line", "data-slot": "agreed-sending" }, bi({
        th: "กำลังส่งลายเซ็นของเครื่องนี้… วางโทรศัพท์ไว้ใกล้กัน",
        en: "Sending this phone's signature… keep the phones close.",
      })),
      h("p", { class: "lender-listening", "data-slot": "lender-listening" }, bi({
        th: "ยังฟังอยู่ เผื่อผู้กู้ไม่ได้รับลายเซ็นของเครื่องนี้ เปิดหน้านี้ไว้จนกว่าโทรศัพท์ของผู้กู้จะขึ้นว่า ตกลงกันแล้ว",
        en: "Still listening, in case the borrower missed this phone's signature. Keep this screen open until the borrower's phone shows Agreed.",
      })),
      h("div", { class: "status-actions", "data-slot": "agreed-actions" }),
      button(T.done, () => go("home"), "button primary"));
  }

  function mismatchBlock(): HTMLElement {
    return h("section", { class: "step-card mismatch-card", "data-slot": "mismatch", hidden: true },
      h("p", { class: "mismatch-badge" }, "✕ ", bi({ th: "ไม่ได้ตกลงกัน", en: "Not agreed" })),
      h("p", { class: "mismatch-reason", "data-slot": "mismatch-reason" }),
      bi({ th: "ยังไม่มีอะไรถูกลงนามหรือบันทึก เริ่มใหม่บนโทรศัพท์ทั้งสองเครื่อง", en: "Nothing was signed or saved. Start over on both phones." }, "p"),
      button(T.startOver, () => go(view)));
  }

  function renderRecord(): void {
    screen.append(h("h1", { class: "agreement-title" }, bi(T.agreed)), agreedBlock());
    const card = screen.querySelector<HTMLElement>('[data-slot="agreed"]')!;
    card.hidden = false;
    card.querySelector<HTMLElement>('[data-slot="lender-listening"]')!.hidden = true;
    if (openedRecord) fillAgreed(openedRecord);
  }

  function renderModule(title: Bilingual, mount: (container: HTMLElement) => { destroy(): void }): void {
    const container = h("div", { class: "module-slot" });
    screen.append(h("h1", { class: "agreement-title" }, bi(title)), container);
    const mounted = safely(() => mount(container), null);
    if (!mounted) container.append(bi({ th: "ส่วนนี้ยังไม่พร้อมใช้งาน", en: "This part isn't available yet." }, "p", { class: "error-line" }));
    cleanups.push(() => safely(() => mounted?.destroy(), undefined));
  }

  function renderSimulate(): void {
    const container = h("div", { class: "module-slot" });
    screen.append(container);
    // The practice run uses the lender's current terms when there are any.
    const mounted = safely(() => mountSimulateView(container, draft ? { terms: draft } : {}), null);
    if (!mounted) container.append(bi({ th: "ส่วนนี้ยังไม่พร้อมใช้งาน", en: "This part isn't available yet." }, "p", { class: "error-line" }));
    else cleanups.push(() => safely(() => mounted.destroy(), undefined));
  }


  function fillAgreed(agreement: SignedAgreement): void {
    const labels = screen.querySelector<HTMLElement>('[data-slot="key-labels"]');
    if (labels) {
      labels.replaceChildren(
        h("dt", {}, bi({ th: "ผู้ให้กู้", en: "Lender" })), h("dd", {}, h("code", {}, keyLabel(agreement.lenderKey)), mine(agreement.lenderKey)),
        h("dt", {}, bi({ th: "ผู้กู้", en: "Borrower" })), h("dd", {}, h("code", {}, keyLabel(agreement.borrowerKey)), mine(agreement.borrowerKey)),
      );
    }
    const exportSlot = screen.querySelector<HTMLElement>('[data-slot="export"]');
    if (exportSlot && !exportSlot.hasChildNodes()) {
      const mounted = safely(() => mountRecordExport(exportSlot, agreement), null);
      if (mounted) cleanups.push(() => safely(() => mounted.destroy(), undefined));
      else exportSlot.append(h("p", { class: "record-text" }, h("code", {}, exportRecord(agreement))));
    }
    fillAgreementText();
  }

  function mine(key: Uint8Array): HTMLElement | null {
    const same = key.length === keys.publicKey.length && key.every((byte, i) => byte === keys.publicKey[i]);
    return same ? bi({ th: " (เครื่องนี้)", en: " (this phone)" }, "span", { class: "mine" }) : null;
  }

  /* ----- updates ----- */

  function update(): void {
    if (view !== "lend" && view !== "receive") return;
    const state = handshake;
    if (!state) return;
    const phase = state.phase;
    const show = (slot: string, visible: boolean) => {
      const element = screen.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (element) element.hidden = !visible;
    };
    if (view === "lend") {
      show("draft", phase === "draft");
      show("sent", phase === "terms-sent");
    } else {
      show("listen-intro", phase === "waiting-for-terms" && !listening && !micBusy);
      show("review", phase === "review");
      show("listening", (phase === "waiting-for-terms" && (listening || micBusy || !!error)) || phase === "waiting-for-lender");
    }
    show("agreed", phase === "agreed");
    show("mismatch", phase === "mismatch");
    const current = stepIndex(state.role, phase);
    for (const item of screen.querySelectorAll<HTMLElement>('[data-slot="steps"] li')) {
      const index = Number(item.dataset.step);
      item.classList.toggle("done", index < current);
      item.classList.toggle("current", index === current);
      if (index === current) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    }
    screen.querySelector('[data-slot="steps"]')?.toggleAttribute("hidden", phase === "mismatch");
    for (const wave of screen.querySelectorAll<HTMLElement>(".listen-wave")) wave.hidden = !(listening && !sending);

    for (const code of screen.querySelectorAll<HTMLElement>('[data-slot="match-code"]')) code.textContent = state.matchCode ?? "--- ---";
    const reason = screen.querySelector<HTMLElement>('[data-slot="mismatch-reason"]');
    if (reason) reason.replaceChildren(state.mismatch ? bi(state.mismatch) : "");
    const reviewFlags = screen.querySelector<HTMLElement>('[data-slot="review-flags"]');
    if (reviewFlags && state.terms && !reviewFlags.hasChildNodes()) {
      for (const flag of safely(() => findRedFlags(state.terms!, state.terms!.createdAt), [])) reviewFlags.append(bi(flag, "p", { class: "red-flag" }));
    }
    if (state.terms) fillAgreementText();
    if (phase === "agreed") {
      const agreement = signedAgreementOf(state);
      if (agreement) fillAgreed(agreement);
      show("lender-listening", state.role === "lender" && listening && !sending);
      show("agreed-sending", sending);
      const agreedActions = screen.querySelector<HTMLElement>('[data-slot="agreed-actions"]');
      if (agreedActions) {
        agreedActions.replaceChildren();
        if (state.role === "lender" && !listening && !sending && !micBusy && tapToListen) {
          agreedActions.append(button({ th: "แตะเพื่อฟังต่อ", en: "Tap to keep listening" }, () => void startListening(), "button primary"));
        }
      }
    }

    const statusText = statusFor(state);
    const status = screen.querySelector<HTMLElement>('[data-slot="status"]');
    if (status) status.replaceChildren(statusText ? bi(statusText) : "");
    for (const line of screen.querySelectorAll<HTMLElement>('[data-slot="notice"]')) line.replaceChildren(notice ? bi(notice) : "");
    for (const line of screen.querySelectorAll<HTMLElement>('[data-slot="error"]')) line.replaceChildren(error ? bi(error) : "");
    updateSignal();

    const actions = screen.querySelector<HTMLElement>('[data-slot="actions"]');
    if (actions) {
      actions.replaceChildren();
      if (tapToSend) {
        const bytes = tapToSend;
        actions.append(button({ th: "แตะเพื่อส่ง", en: "Tap to send" }, () => void chirp(bytes), "button primary"));
      }
      if (tapToListen) actions.append(button({ th: "แตะเพื่อฟังต่อ", en: "Tap to keep listening" }, () => void startListening(), "button primary"));
      if ((phase === "terms-sent" || phase === "waiting-for-lender") && !sending && state.lastSent) {
        actions.append(button(T.sendAgain, () => {
          apply(step(requireHandshake(), { type: "send-again" }));
          if (handshake?.phase === "waiting-for-lender") void sendQueue.then(() => waitForAnswer());
        }));
      }
      if (phase !== "agreed" && phase !== "mismatch" && (phase !== "waiting-for-terms" || listening)) {
        actions.append(button(T.startOver, () => go(view), "link-button"));
      }
    }
  }

  function updateSignal(): void {
    const line = screen.querySelector<HTMLElement>('[data-slot="signal"]');
    if (!line) return;
    if (!signalLine || !listening) line.replaceChildren();
    else if (typeof signalLine === "string") line.textContent = signalLine;
    else line.replaceChildren(bi(signalLine));
  }

  function statusFor(state: HandshakeState): Bilingual | null {
    if (micBusy) return { th: "กำลังเปิดไมโครโฟน…", en: "Starting the microphone…" };
    if (state.phase === "terms-sent") {
      return sending
        ? { th: "กำลังส่งเงื่อนไข… วางโทรศัพท์ไว้ใกล้กัน", en: "Sending the terms… keep the phones close." }
        : listening
          ? { th: "กำลังฟังลายเซ็นของผู้กู้…", en: "Listening for the borrower's signature…" }
          : { th: "ส่งเงื่อนไขแล้ว", en: "Terms sent." };
    }
    if (state.phase === "waiting-for-terms") return listening ? { th: "กำลังฟังโทรศัพท์ของผู้ให้กู้…", en: "Listening for the lender's phone…" } : null;
    if (state.phase === "waiting-for-lender") {
      return sending
        ? { th: "กำลังส่งลายเซ็นของคุณ…", en: "Sending your signature…" }
        : listening
          ? { th: "กำลังฟังลายเซ็นของผู้ให้กู้…", en: "Listening for the lender's signature…" }
          : { th: "ส่งลายเซ็นแล้ว", en: "Signature sent." };
    }
    return null;
  }

  // Dev server only (removed from production builds): lets automated browser
  // tests read the last chirped message and inject one as if it were heard.
  let debugLastSent: Uint8Array | null = null;
  let debugMicOpenDuringSend: boolean | null = null;
  if (import.meta.env.DEV) {
    (globalThis as { chirpDebug?: unknown }).chirpDebug = {
      lastSent: () => (debugLastSent ? Array.from(debugLastSent, (b) => b.toString(16).padStart(2, "0")).join("") : null),
      micOpenDuringLastSend: () => debugMicOpenDuringSend,
      keepMicOpen: () => keepMicOpen,
      hear: (hex: string) => {
        if (handshake) apply(step(handshake, { type: "heard", bytes: Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16)) }));
      },
    };
  }

  render();
  return {
    destroy() {
      leave();
      root.replaceChildren();
    },
  };
}
