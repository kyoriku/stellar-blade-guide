import type { Page } from '@playwright/test';

// The browser closes a dialog at once and sends its close event a task or a frame later, so an
// answer can land in between. This holds every dialog's close event back until `letGo` sends it on.
export async function holdCloseEvent(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const w = window as unknown as { __held: HTMLDialogElement[]; __holding: boolean };
    w.__held = [];
    w.__holding = true;
    window.addEventListener('close', e => {
      if (!w.__holding || !(e.target instanceof HTMLDialogElement)) return;
      e.stopImmediatePropagation();
      w.__held.push(e.target);
    }, { capture: true });
  });
  return () => page.evaluate(() => {
    const w = window as unknown as { __held: HTMLDialogElement[]; __holding: boolean };
    w.__holding = false;
    for (const d of w.__held) d.dispatchEvent(new Event('close'));
  });
}
