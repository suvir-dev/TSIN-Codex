// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHoldButton } from "./hold-button";

afterEach(() => vi.useRealTimers());

function press(button: HTMLElement, type: "pointerdown" | "pointerup") {
  button.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1 }));
}

describe("hold button", () => {
  it("confirms only after the full hold, then reports the release", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    const onRelease = vi.fn();
    const hold = createHoldButton({ label: { th: "ลงนาม", en: "Sign" }, onConfirm, onRelease, holdMs: 1_500 });
    document.body.append(hold.element);
    press(hold.element, "pointerdown");
    vi.advanceTimersByTime(1_499);
    expect(onConfirm).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onConfirm).toHaveBeenCalledOnce();
    press(hold.element, "pointerup");
    expect(onRelease).toHaveBeenCalledOnce();
  });

  it("does nothing when let go early", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    const onRelease = vi.fn();
    const hold = createHoldButton({ label: { th: "ลงนาม", en: "Sign" }, onConfirm, onRelease });
    document.body.append(hold.element);
    press(hold.element, "pointerdown");
    vi.advanceTimersByTime(800);
    press(hold.element, "pointerup");
    vi.advanceTimersByTime(2_000);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onRelease).not.toHaveBeenCalled();
  });
});
