import type { Locator, Page } from '@playwright/test';

// The elements in the app's root that are inert, each by its place in the root, so two readings of
// one page compare. What the phone menu holds is left out: its sections are inert while collapsed.
export const inertInRoot = (page: Page) => page.evaluate(() => {
  const root = document.getElementById('root')!;
  const place = (el: Element) => {
    const steps: string[] = [];
    for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
      steps.unshift(`${n.tagName.toLowerCase()}${[...n.parentElement!.children].indexOf(n)}`);
    }
    return steps.join(' > ');
  };
  return [...root.querySelectorAll('[inert]')]
    .filter(el => !el.parentElement!.closest('#mobile-menu'))
    .map(place)
    .sort();
});

// Focuses the last control in `selector` that can take focus, as the end of a Tab walk through it.
export const focusLastIn = (page: Page, selector: string) => page.evaluate((selector) => {
  const controls = [...document.querySelector(selector)!.querySelectorAll<HTMLElement>('a[href], button, input')]
    .filter(el => !el.closest('[inert]') && el.getClientRects().length > 0);
  const last = controls.at(-1)!;
  last.focus();
  return (last.getAttribute('aria-label') ?? last.textContent ?? '').trim();
}, selector);

// Where each of `presses` Tabs puts focus: the first of `places` (a label to a selector) holding it,
// 'nothing' for the window itself between the last control and the first, 'outside the app' for a
// toast, or 'page: ' and the control's name for anything else in the app.
export async function tabStops(page: Page, presses: number, places: Record<string, string>): Promise<string[]> {
  const stops: string[] = [];
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate((places) => {
      const active = document.activeElement;
      if (!active || active === document.body) return 'nothing';
      for (const [label, selector] of Object.entries(places)) if (active.closest(selector)) return label;
      if (!document.getElementById('root')!.contains(active)) return 'outside the app';
      return `page: ${(active.getAttribute('aria-label') ?? active.textContent ?? '').trim().slice(0, 40)}`;
    }, places));
  }
  return stops;
}

// Whether the element sits in an inert subtree, itself included.
export const underInert = (locator: Locator) => locator.evaluate(el => !!el.closest('[inert]'));
