import type { Page } from '@playwright/test';

// The mouse's Back or Forward side button, through the devtools protocol, as a real mouse sends it:
// the press, then the release, which goes through history. Pressed at (x, y).
export async function pressHistoryButton(page: Page, button: 'back' | 'forward', x = 900, y = 600) {
  const cdp = await page.context().newCDPSession(page);
  const buttons = button === 'back' ? 8 : 16;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 });
  await cdp.detach();
}
