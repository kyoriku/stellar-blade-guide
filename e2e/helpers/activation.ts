import type { Locator } from '@playwright/test';

// Whether target has focus and shows the ring.
export const ringOn = (target: Locator) => target.evaluate(el => el === document.activeElement && el.matches(':focus-visible'));
