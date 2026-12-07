import type { Locator } from '@playwright/test';

// A screen reader's activation of el, replayed as each engine's source dispatches it: Chromium's
// clicks with the left button still held (buttons 1) and Firefox's with no pointer type, where a
// real click has released the button and has one.
export const ACTIVATIONS = {
  // Focus first, then pointerdown, mousedown, pointerup, mouseup and a click with detail 1,
  // pointer type "mouse" and buttons 1 (ax_object.cc, simulated_event_util.cc).
  Chromium: (el: HTMLElement) => {
    el.focus();
    const o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 1, clientY: 1 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerType: 'mouse', pointerId: 1, isPrimary: true, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...o, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerType: 'mouse', pointerId: 1, isPrimary: true, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('click', { ...o, pointerType: 'mouse', pointerId: 1, isPrimary: true, detail: 1, buttons: 1 }));
  },
  // Mousedown, mouseup and a click with detail 1 and no pointer type, with no pointer events
  // (LocalAccessible.cpp).
  Firefox: (el: HTMLElement) => {
    const o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 1, clientY: 1 };
    el.dispatchEvent(new MouseEvent('mousedown', { ...o, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mouseup', o));
    el.dispatchEvent(new PointerEvent('click', { ...o, pointerType: '', pointerId: 0, detail: 1 }));
  },
};

// Whether target has focus and shows the ring.
export const ringOn = (target: Locator) => target.evaluate(el => el === document.activeElement && el.matches(':focus-visible'));
