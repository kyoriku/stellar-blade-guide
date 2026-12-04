import { expect, type Page } from '@playwright/test';

// The scroll memory (client/src/hooks/useScrollMemory.ts) keeps each history entry's place in
// session storage under this key, filed under the entry's name as the app gives it.
const SCROLL_KEY = 'sb_scroll';

export interface SavedPlace { p: string; y: number; a?: { id: string; dy: number }; t: number }

// The current entry's name: React Router's key; the id the first entry gets at load (sbEntry),
// or the Navigation API's key for a typed fragment, which that id is where there is one; else the
// address (utils/scrollMemory.ts).
export const entryKeyHere = (page: Page) => page.evaluate(() => {
  const state = history.state as { key?: unknown; sbEntry?: unknown } | null;
  if (typeof state?.key === 'string') return `r:${state.key}`;
  if (typeof state?.sbEntry === 'string' && state.sbEntry) return `e:${state.sbEntry}`;
  const nav = (window as unknown as { navigation?: { currentEntry?: { key?: string } | null } }).navigation;
  const key = nav?.currentEntry?.key;
  return `e:${key || location.pathname + location.hash}`;
});

export const savedPlaces = (page: Page) => page.evaluate((storageKey) => {
  const raw = sessionStorage.getItem(storageKey);
  return raw ? (JSON.parse(raw) as { entries: Record<string, SavedPlace> }).entries : {};
}, SCROLL_KEY);

export const savedY = async (page: Page, key: string) => (await savedPlaces(page))[key]?.y;

// Scrolls, and resolves two frames on, once the scroll event has been handled.
export const scrollAndWait = (page: Page, y: number) => page.evaluate((y) => new Promise<number>(resolve => {
  window.scrollTo(0, y);
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY)));
}), y);

// After a load, or a Back or Forward, nothing counts until the browser's own restore settles.
export const settle = (page: Page) => page.waitForTimeout(400);

// A level or type page whose cards are on screen.
export const cardsShow = (page: Page) => expect(page.locator('section[id] article[id]').first()).toBeVisible();

// Every pushState and replaceState the page makes from document start, with its state and address.
export async function recordHistoryCalls(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { historyCalls: { method: string; state: unknown; url: string | null }[] };
    w.historyCalls = [];
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = History.prototype[method];
      History.prototype[method] = function (this: History, state: unknown, unused: string, url?: string | URL | null) {
        w.historyCalls.push({ method, state: JSON.parse(JSON.stringify(state ?? null)), url: url == null ? null : String(url) });
        return original.call(this, state, unused, url);
      };
    }
  });
  return () => page.evaluate(() => (window as unknown as { historyCalls: { method: string; state: unknown; url: string | null }[] }).historyCalls);
}

// Leaves for another site and comes back: Playwright's Chromium keeps no back-forward cache, so
// the page is rebuilt from scratch, as after a long time away.
export async function rebuild(page: Page) {
  await page.goto('about:blank');
  await page.goBack();
}

// The page sits at `y`, within a pixel, within `timeout`.
export const landsAt = (page: Page, y: number, message?: string, timeout = 10_000) =>
  expect.poll(() => page.evaluate((y) => Math.abs(window.scrollY - y) <= 1, y), { message, timeout }).toBe(true);

// Scrolls to `y` and waits for the place to be saved there.
export async function leaveAt(page: Page, y: number): Promise<string> {
  expect(await scrollAndWait(page, y), `the page reaches ${y}`).toBe(y);
  const key = await entryKeyHere(page);
  await expect.poll(() => savedY(page, key)).toBe(y);
  return key;
}

// A walkthrough whose sections are on screen.
export const sectionsShow = (page: Page) => expect(page.locator('div.walkthrough-content[id]').first()).toBeVisible();

// Changes the place saved for `key` to `y`, with no element, so only the app's restore can take
// the page there: the browser's own restore goes back to where the page was left.
export const fileInstead = (page: Page, key: string, y: number) => page.evaluate(({ key, y }) => {
  const stored = JSON.parse(sessionStorage.getItem('sb_scroll')!) as { entries: Record<string, { y: number; a?: unknown }> };
  stored.entries[key] = { ...stored.entries[key], y };
  delete stored.entries[key].a;
  sessionStorage.setItem('sb_scroll', JSON.stringify(stored));
}, { key, y });
