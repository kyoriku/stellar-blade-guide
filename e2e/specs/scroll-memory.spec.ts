import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { cardsShow, entryKeyHere, recordHistoryCalls, savedPlaces, savedY, scrollAndWait, settle } from '../helpers/scroll';

// The scroll memory keeps each history entry's place in the tab's session storage, filed under
// the entry: React Router's key, or an id the visit's first entry gets in the one history call a
// page makes at load. Saving makes no history call. A place counts only while the page's content
// is on screen, no scroll lock is on and nothing has crashed, and it is written when scrolling
// pauses, at once at the top, on a link click, on Back or Forward and when the next navigation
// commits.

const LEVEL = '/levels/eidos-7';

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const nextLink = (page: Page) => page.locator('main a').filter({ hasText: /^Next/ });

async function openLevel(page: Page) {
  await page.goto(LEVEL);
  await cardsShow(page);
  await settle(page);
}

// Scrolls, then 25 ms after the scroll event clicks the first element `selector` finds, with the
// DOM's click so nothing scrolls it into view first: a press quicker than the pause that saves.
const scrollThenClick = (page: Page, y: number, selector: string, text?: string) =>
  page.evaluate(({ y, selector, text }) => new Promise<void>(resolve => {
    addEventListener('scroll', () => setTimeout(() => {
      const target = [...document.querySelectorAll<HTMLElement>(selector)]
        .find(el => text === undefined || el.textContent?.trim().startsWith(text));
      target!.click();
      resolve();
    }, 25), { once: true });
    window.scrollTo(0, y);
  }), { y, selector, text });

// Scrolls, then goes Back 25 ms after the scroll event.
const scrollThenBack = (page: Page, y: number) => page.evaluate((y) => new Promise<void>(resolve => {
  addEventListener('scroll', () => setTimeout(() => { history.back(); resolve(); }, 25), { once: true });
  window.scrollTo(0, y);
}), y);

// The rule a place's element follows: of the jump targets and comments on screen, the one whose top
// is nearest the band below the navbar (80 px).
const nearestAnchor = (page: Page) => page.evaluate(() => {
  let found: { id: string; dy: number } | null = null;
  let nearest = Infinity;
  for (const el of document.querySelectorAll<HTMLElement>('.scroll-anchor[id], [id^="comment-"]')) {
    const { top, bottom, height } = el.getBoundingClientRect();
    if (height === 0 || bottom <= 80 || top >= innerHeight) continue;
    if (Math.abs(top - 80) < nearest) {
      found = { id: el.id, dy: Math.round(top) };
      nearest = Math.abs(top - 80);
    }
  }
  return found;
});

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test.describe('the entry a place is filed under', () => {
  test('a fresh load makes one history call, which gives the first entry an id that a reload keeps', async ({ page }) => {
    const calls = await recordHistoryCalls(page);
    await page.goto(LEVEL);
    await cardsShow(page);
    const made = await calls();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ method: 'replaceState', url: null, state: { idx: 0 } });
    const id = (made[0].state as { sbEntry?: unknown }).sbEntry;
    expect(typeof id).toBe('string');

    await page.reload();
    await cardsShow(page);
    expect(await calls()).toEqual([]);
    expect(await page.evaluate(() => (history.state as { sbEntry?: unknown }).sbEntry)).toBe(id);
  });

  // startEntry (utils/historyEntry.ts) relies on React Router skipping its start-up write for an
  // entry with an idx, and entryKey (utils/scrollMemory.ts) files places under React Router's key.
  // A React Router update that changes the state it keeps fails here.
  test("React Router's history state keeps the shape the scroll memory relies on", async ({ page }) => {
    const calls = await recordHistoryCalls(page);
    await page.goto(LEVEL);
    await cardsShow(page);
    const first = await page.evaluate(() => history.state);
    expect(first, 'the first entry, as startEntry wrote it').toEqual({ idx: 0, sbEntry: expect.any(String) });
    await settle(page);

    await nextLink(page).click();
    await expect(heading(page, 'Xion')).toBeVisible();
    await cardsShow(page);
    const pushed = await page.evaluate(() => history.state) as { key: string };
    expect(pushed, "a link's entry, as React Router wrote it").toEqual({ usr: null, key: expect.any(String), idx: 1 });
    expect((await calls()).map(c => c.method), 'React Router made no start-up write').toEqual(['replaceState', 'pushState']);
    await scrollAndWait(page, 900);
    await expect.poll(() => savedY(page, `r:${pushed.key}`), "a place is filed under React Router's key").toBe(900);

    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    expect(await page.evaluate(() => history.state), 'Back leaves the first entry as it was').toEqual(first);
  });

  test('nothing patches history.pushState or replaceState, even for one call', async ({ page }) => {
    // Before any of the app's code runs: the browser's own methods, behind accessors that record
    // every assignment to them, on History.prototype or on window.history, even one put back later.
    await page.addInitScript(() => {
      const w = window as unknown as { nativeHistory: unknown[]; historyPatches: string[] };
      w.nativeHistory = [History.prototype.pushState, History.prototype.replaceState];
      w.historyPatches = [];
      for (const name of ['pushState', 'replaceState'] as const) {
        let current = History.prototype[name];
        Object.defineProperty(History.prototype, name, {
          configurable: true,
          get: () => current,
          set(value) {
            w.historyPatches.push(name);
            current = value;
          },
        });
      }
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openLevel(page);
    // Each writes history its own way: a scroll pause, a Contents jump, a filter, a link and Back.
    await scrollAndWait(page, 1500);
    await page.waitForTimeout(400);
    await page.locator('aside a[href="#parking-tower"]').click();
    await page.getByRole('button', { name: 'NG+', exact: true }).click();
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await nextLink(page).click();
    await expect(heading(page, 'Xion')).toBeVisible();
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();

    const patched = await page.evaluate(() => {
      const w = window as unknown as { nativeHistory: unknown[]; historyPatches: string[] };
      const [push, replace] = w.nativeHistory;
      return {
        assignments: w.historyPatches,
        prototype: History.prototype.pushState === push && History.prototype.replaceState === replace,
        onHistory: Object.getOwnPropertyNames(window.history),
      };
    });
    expect(patched).toEqual({ assignments: [], prototype: true, onHistory: [] });
  });

  test('with no Navigation API, a typed fragment is filed under its address, which a reload keeps', async ({ page }) => {
    // As in Safari before 26.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'navigation', { configurable: true, value: undefined });
    });
    await openLevel(page);
    await page.evaluate(() => { location.hash = 'parking-tower'; });
    await settle(page);
    const key = await entryKeyHere(page);
    expect(key).toBe(`e:${LEVEL}#parking-tower`);
    await scrollAndWait(page, 1800);
    await expect.poll(() => savedY(page, key)).toBe(1800);

    await page.reload();
    await cardsShow(page);
    expect(await page.evaluate(() => (history.state as { sbEntry?: unknown }).sbEntry)).toBe(`${LEVEL}#parking-tower`);
    expect(await entryKeyHere(page)).toBe(key);
  });

  test('an address with capitals takes its lowercase path in that same call', async ({ page }) => {
    const calls = await recordHistoryCalls(page);
    await page.goto('/Levels/Eidos-7');
    await cardsShow(page);
    const made = await calls();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ method: 'replaceState', url: LEVEL, state: { idx: 0 } });
    expect(typeof (made[0].state as { sbEntry?: unknown }).sbEntry).toBe('string');
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
  });

  test('a typed fragment is filed under the Navigation API key, which a reload keeps', async ({ page }) => {
    await openLevel(page);
    await page.evaluate(() => { location.hash = 'parking-tower'; });
    await settle(page);
    const navigationKey = await page.evaluate(() =>
      (window as unknown as { navigation: { currentEntry: { key: string } } }).navigation.currentEntry.key);
    const key = await entryKeyHere(page);
    expect(key).toBe(`e:${navigationKey}`);
    await scrollAndWait(page, 1800);
    await expect.poll(() => savedY(page, key)).toBe(1800);

    await page.reload();
    await cardsShow(page);
    expect(await page.evaluate(() => (history.state as { sbEntry?: unknown }).sbEntry)).toBe(navigationKey);
    expect(await entryKeyHere(page)).toBe(key);
    expect(await savedY(page, key)).toBe(1800);
  });
});

test.describe('saving', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a pause saves the place, with the element at the top of the screen', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    expect(await scrollAndWait(page, 3000)).toBe(3000);
    await expect.poll(() => savedY(page, key)).toBe(3000);
    const { a, p } = (await savedPlaces(page))[key];
    expect(p).toBe(LEVEL);
    expect(a, 'the element nearest the top of the screen').toEqual(await nearestAnchor(page));
  });

  test('reaching the top saves at once', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollAndWait(page, 3000);
    await expect.poll(() => savedY(page, key)).toBe(3000);
    // Two frames on, well inside the pause that saves.
    await scrollAndWait(page, 0);
    expect(await savedY(page, key)).toBe(0);
  });

  test('pulled past the top, as iOS reports it, the place is the top, saved at once', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollAndWait(page, 2000);
    await expect.poll(() => savedY(page, key)).toBe(2000);
    // WebKit on iOS reports a negative offset while the page is pulled down past the top.
    await page.evaluate(() => new Promise<void>(resolve => {
      Object.defineProperty(window, 'scrollY', { configurable: true, get: () => -60 });
      dispatchEvent(new Event('scroll'));
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    expect(await savedY(page, key)).toBe(0);
    await page.waitForTimeout(400);
    expect(await savedY(page, key)).toBe(0);
  });

  test('a link followed 25 ms after scrolling saves the exact place, with its anchor', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollThenClick(page, 2345, 'main a', 'Next');
    await expect(heading(page, 'Xion')).toBeVisible();
    // The anchor is read on the click, while the page is still the one left.
    const { y, a } = (await savedPlaces(page))[key];
    expect(y).toBe(2345);
    expect(a, 'an anchor').toBeDefined();
  });

  test('Back 25 ms after scrolling saves the exact place, with the element at its top', async ({ page }) => {
    await openLevel(page);
    await nextLink(page).click();
    await expect(heading(page, 'Xion')).toBeVisible();
    await cardsShow(page);
    const key = await entryKeyHere(page);
    await scrollThenBack(page, 1500);
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    const { y, a } = (await savedPlaces(page))[key];
    expect(y).toBe(1500);
    expect(a, 'an anchor, read before the page went').toBeDefined();
    // Back on that page at that offset, the element sits where the place says.
    await page.goForward();
    await expect(heading(page, 'Xion')).toBeVisible();
    await cardsShow(page);
    await scrollAndWait(page, 1500);
    expect(await nearestAnchor(page)).toEqual(a);
  });

  test('a search pick by Enter just after scrolling saves the exact place, as the next page commits', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await page.route('**/api/search/**', route => route.fulfill({
      json: { query: 'e2e', total: 1, results: [{ kind: 'level', id: 1, title: 'Xion', snippet: null, navigation_url: '/levels/xion', score: 4 }] },
    }));
    await page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true }).click();
    await page.getByPlaceholder('Search…').fill('e2e');
    await expect(page.locator('.animate-drop-in').getByRole('link', { name: 'Xion', exact: true })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    // No click and no Back: only the commit can save it, well inside the pause.
    await scrollAndWait(page, 2222);
    await page.keyboard.press('Enter');
    await expect(heading(page, 'Xion')).toBeVisible();
    expect(await savedY(page, key)).toBe(2222);
  });

  test('just after Back nothing counts, until the browser has had time to restore the place', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollThenClick(page, 1200, 'main a', 'Next');
    await expect(heading(page, 'Xion')).toBeVisible();
    await cardsShow(page);
    // Firefox restores a same-document Back in steps; a scroll 50 ms after one doesn't count.
    await page.evaluate(() => new Promise<void>(resolve => {
      addEventListener('popstate', () => setTimeout(() => { window.scrollTo(0, 1777); resolve(); }, 50), { once: true });
      history.back();
    }));
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await page.waitForTimeout(400);
    expect(await savedY(page, key)).toBe(1200);
    await scrollAndWait(page, 1888);
    await expect.poll(() => savedY(page, key)).toBe(1888);
  });

  test('saving makes no history call', async ({ page }) => {
    const calls = await recordHistoryCalls(page);
    await openLevel(page);
    const first = await entryKeyHere(page);
    for (const y of [1000, 2500, 0]) {
      await scrollAndWait(page, y);
      await page.waitForTimeout(400);
    }
    await scrollThenClick(page, 1200, 'main a', 'Next');
    await expect(heading(page, 'Xion')).toBeVisible();
    await cardsShow(page);
    const second = await entryKeyHere(page);
    await scrollAndWait(page, 800);
    await page.waitForTimeout(400);
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();

    expect((await calls()).map(c => c.method)).toEqual(['replaceState', 'pushState']);
    const places = await savedPlaces(page);
    expect(places[first]?.y).toBe(1200);
    expect(places[second]?.y).toBe(800);
  });

  test('after a load, nothing counts until the content has been on screen a moment', async ({ page }) => {
    // A scroll 50 ms after the first card shows, inside the quiet that lets a browser's restore land.
    await page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        if (!document.querySelector('section[id] article[id]')) return;
        observer.disconnect();
        setTimeout(() => window.scrollTo(0, 1555), 50);
      }).observe(document, { childList: true, subtree: true });
    });
    // Held long enough that a quiet counted from the first commit would be over.
    const { release, seen } = await holdRoute(page, '**/api/levels/eidos-7');
    await page.goto(LEVEL);
    await seen;
    await page.waitForTimeout(600);
    release();
    await cardsShow(page);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1555);
    await page.waitForTimeout(400);
    const key = await entryKeyHere(page);
    expect(await savedY(page, key)).toBeUndefined();
    await scrollAndWait(page, 1666);
    await expect.poll(() => savedY(page, key)).toBe(1666);
  });

  test('a pick of the page already open keeps its place under the new key', async ({ page }) => {
    await openLevel(page);
    const first = await entryKeyHere(page);
    await scrollThenClick(page, 3000, 'main a', 'Next');
    await expect(heading(page, 'Xion')).toBeVisible();
    expect(await savedY(page, first)).toBe(3000);
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await settle(page);

    // Without a scroll since Back, the search's own result for this page replaces the entry.
    await page.route('**/api/search/**', route => route.fulfill({
      json: { query: 'e2e', total: 1, results: [{ kind: 'level', id: 1, title: 'Eidos 7', snippet: null, navigation_url: LEVEL, score: 4 }] },
    }));
    await page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true }).click();
    await page.getByPlaceholder('Search…').fill('e2e');
    await page.locator('.animate-drop-in').getByRole('link', { name: 'Eidos 7', exact: true }).click();
    await expect.poll(() => entryKeyHere(page)).not.toBe(first);
    const replaced = await entryKeyHere(page);
    const places = await savedPlaces(page);
    expect(places[replaced]?.y).toBe(3000);
    expect(places[first], 'the replaced entry has gone').toBeUndefined();
  });

  test('nothing counts while the page loads', async ({ page }) => {
    await openLevel(page);
    const { release, seen } = await holdRoute(page, '**/api/levels/xion');
    await nextLink(page).click();
    await seen;
    await expect(page).toHaveURL(/\/levels\/xion$/);
    const key = await entryKeyHere(page);
    expect(await scrollAndWait(page, 700), 'the skeleton scrolls').toBeGreaterThan(0);
    await page.waitForTimeout(400);
    expect((await savedPlaces(page))[key]).toBeUndefined();

    release();
    await cardsShow(page);
    await scrollAndWait(page, 900);
    await expect.poll(() => savedY(page, key)).toBe(900);
  });
});

test.describe('the error screen', () => {
  test.use({ viewport: { width: 1280, height: 400 } });

  test("nothing counts under the page's error screen", async ({ page }) => {
    await openLevel(page);
    // An answer the page can't read crashes it, as page-error-boundary.spec.ts does.
    await page.route('**/api/levels/xion', route => route.fulfill({ json: null }));
    await nextLink(page).click();
    await expect(page.getByRole('heading', { name: 'Something went wrong', exact: true })).toBeVisible();
    const key = await entryKeyHere(page);
    expect(await scrollAndWait(page, 300), 'the error screen scrolls').toBeGreaterThan(0);
    await page.waitForTimeout(400);
    expect((await savedPlaces(page))[key]).toBeUndefined();
  });
});

test.describe('the root error page', () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  test('nothing counts once the whole site has crashed', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollAndWait(page, 1234);
    await expect.poll(() => savedY(page, key)).toBe(1234);
    // An answer the navbar's search can't read crashes it, outside the page's error boundary.
    await page.route('**/api/search/**', route => route.fulfill({ json: { query: 'e2e', total: 1, results: null } }));
    await page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true }).click();
    await page.getByPlaceholder('Search…').fill('e2e');
    await expect(page.getByRole('heading', { name: 'Something went wrong', exact: true })).toBeVisible();
    await expect(page.locator('nav')).toHaveCount(0);
    expect(await scrollAndWait(page, 0)).toBe(0);
    await page.waitForTimeout(400);
    expect(await savedY(page, key)).toBe(1234);
  });
});

test.describe('under a scroll lock', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const bodyLocked = (page: Page) => expect.poll(() => page.evaluate(() => getComputedStyle(document.body).overflowY)).toBe('hidden');

  test('a scroll just before the menu opens is kept, and nothing is noted while it is open', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollThenClick(page, 2222, 'button[aria-label="Toggle menu"]');
    await bodyLocked(page);
    await expect.poll(() => savedY(page, key)).toBe(2222);
    expect(await scrollAndWait(page, 3000)).toBe(3000);
    await page.waitForTimeout(400);
    expect(await savedY(page, key)).toBe(2222);
  });

  test("a scroll just before the image viewer opens is kept, and nothing is noted while it's open", async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollThenClick(page, 2600, 'section[id] article[id] button:has(img)');
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('yarl__no_scroll'))).toBe(true);
    await bodyLocked(page);
    await expect.poll(() => savedY(page, key)).toBe(2600);
    expect(await scrollAndWait(page, 3400)).toBe(3400);
    await page.waitForTimeout(400);
    expect(await savedY(page, key)).toBe(2600);
  });

  test('a link followed with the menu open saves the place from before it opened', async ({ page }) => {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollAndWait(page, 2500);
    await page.getByRole('button', { name: 'Toggle menu', exact: true }).click();
    await bodyLocked(page);
    await scrollAndWait(page, 3000);
    // The logo, a link the open menu leaves on screen.
    await page.evaluate(() => (document.querySelector('nav a[href="/"]') as HTMLAnchorElement).click());
    await expect(page).toHaveURL(/\/$/);
    expect(await savedY(page, key)).toBe(2500);
  });
});
