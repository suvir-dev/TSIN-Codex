/**
 * A button that confirms only after being held, so nothing is sent or signed
 * by an accidental tap. Works with touch, mouse, and the keyboard (hold Space
 * or Enter). Owner: lead.
 */
import type { Bilingual } from "./types";

export const HOLD_MS = 1_500;

export interface HoldButton {
  element: HTMLButtonElement;
  setDisabled(disabled: boolean): void;
  setLabel(label: Bilingual): void;
}

export interface HoldButtonOptions {
  label: Bilingual;
  /** Called once the hold completes. */
  onConfirm(): void;
  /** Called the moment the hold starts (inside the press), e.g. to unlock audio. */
  onPress?(): void;
  /**
   * Called when the finger lifts (or the key is released) after a completed
   * hold. This runs inside a real user event, which some phone features
   * (like the iPhone haptic) need; the confirmation itself runs on a timer.
   */
  onRelease?(): void;
  holdMs?: number;
}

let hintCount = 0;

export function createHoldButton(options: HoldButtonOptions): HoldButton {
  const holdMs = options.holdMs ?? HOLD_MS;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "hold-button";
  button.style.setProperty("--hold-ms", `${holdMs}ms`);
  const hintId = `hold-hint-${++hintCount}`;
  button.setAttribute("aria-describedby", hintId);
  button.innerHTML = `<span class="hold-fill" aria-hidden="true"></span><span class="hold-label"></span><span class="hold-hint" id="${hintId}"></span>`;
  const label = button.querySelector<HTMLElement>(".hold-label")!;
  const hint = button.querySelector<HTMLElement>(".hold-hint")!;
  hint.innerHTML = `<span lang="th">กดค้างไว้ ${holdMs / 1000} วินาที</span> · <span lang="en">Hold for ${holdMs / 1000} s</span>`;

  let timer: number | undefined;
  let confirmedAt = 0;
  const release = () => {
    if (confirmedAt && Date.now() - confirmedAt < 5_000) options.onRelease?.();
    confirmedAt = 0;
  };
  const cancel = () => {
    window.clearTimeout(timer);
    timer = undefined;
    button.classList.remove("holding");
  };
  const start = () => {
    if (button.disabled || timer !== undefined) return;
    options.onPress?.();
    button.classList.add("holding");
    timer = window.setTimeout(() => {
      timer = undefined;
      button.classList.remove("holding");
      button.classList.add("confirmed");
      confirmedAt = Date.now();
      window.setTimeout(() => button.classList.remove("confirmed"), 600);
      options.onConfirm();
    }, holdMs);
  };

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    try {
      button.setPointerCapture(event.pointerId);
    } catch {
      /* Capture is a nicety; the hold works without it. */
    }
    start();
  });
  button.addEventListener("pointerup", release);
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) button.addEventListener(type, cancel);
  button.addEventListener("keydown", (event) => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) {
      event.preventDefault();
      start();
    }
  });
  button.addEventListener("keyup", (event) => {
    if (event.key === " " || event.key === "Enter") {
      release();
      cancel();
    }
  });
  button.addEventListener("blur", cancel);
  // A long press must not open the phone's context menu or select text.
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  // Plain clicks do nothing; only a completed hold confirms.
  button.addEventListener("click", (event) => event.preventDefault());

  const setLabel = (text: Bilingual) => {
    label.innerHTML = "";
    const th = document.createElement("span");
    th.lang = "th";
    th.textContent = text.th;
    const en = document.createElement("span");
    en.lang = "en";
    en.textContent = text.en;
    label.append(th, en);
  };
  setLabel(options.label);

  return {
    element: button,
    setDisabled(disabled) {
      button.disabled = disabled;
      if (disabled) cancel();
    },
    setLabel,
  };
}
