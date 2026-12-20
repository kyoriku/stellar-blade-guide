import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { readFixtures } from '../helpers/db';
import { defaultFontSize } from '../helpers/font';
import { holdRoute } from '../helpers/route';
import { cardsShow, entryKeyHere, fileInstead, landsAt, leaveAt, rebuild, recordHistoryCalls, savedPlaces, savedY, scrollAndWait, sectionsShow, settle, tabStartsHere } from '../helpers/scroll';
import { CRASH_MESSAGE, CRASH_TITLE } from '../../client/src/constants/errorCopy';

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
// is nearest the band below the navbar (its bottom plus 1rem less a pixel: 80 px at the default font),
// or below `at` when given.
const nearestAnchor = (page: Page, at?: number) => page.evaluate((at) => {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const band = at ?? document.querySelector('nav')!.getBoundingClientRect().bottom + rem - 1;
  let found: { id: string; dy: number } | null = null;
  let nearest = Infinity;
  for (const el of document.querySelectorAll<HTMLElement>('.scroll-anchor[id], [id^="comment-"]')) {
    const { top, bottom, height } = el.getBoundingClientRect();
    if (height === 0 || bottom <= band || top >= innerHeight) continue;
    if (Math.abs(top - band) < nearest) {
      found = { id: el.id, dy: Math.round(top) };
      nearest = Math.abs(top - band);
    }
  }
  return found;
}, at);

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
    // Typed as a reader types it, in the address bar. Set from a script, the hash fires popstate
    // inside that script, which React renders late instead of inside the event.
    await page.goto(`${LEVEL}#parking-tower`);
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

  // The band follows the navbar, whose height follows the reader's default font size: at 24px the
  // bar ends at 97px and the band at 120. With the band at 80, a section whose top is still behind
  // the bar would be the place's element.
  test('with a larger default font, the element saved is the one nearest the band below the taller navbar', async ({ page }) => {
    await defaultFontSize(page, 24);
    await openLevel(page);
    const key = await entryKeyHere(page);
    const y = await page.evaluate(() => {
      const sections = [...document.querySelectorAll<HTMLElement>('section.scroll-anchor[id]')];
      const section = sections[Math.floor(sections.length / 2)];
      return Math.round(section.getBoundingClientRect().top + scrollY - 85);
    });
    expect(await scrollAndWait(page, y)).toBe(y);
    await expect.poll(() => savedY(page, key)).toBe(y);
    const want = await nearestAnchor(page);
    expect(want?.id, 'the band at 80px would pick another element').not.toBe((await nearestAnchor(page, 80))?.id);
    expect((await savedPlaces(page))[key].a).toEqual(want);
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
    await expect(page.locator('.animate-drop-in').getByRole('option', { name: 'Xion', exact: true })).toBeVisible();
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

  // Eidos 7 left at 1200 for Xion by its Next link: the key of the entry left.
  async function leaveForXion(page: Page) {
    await openLevel(page);
    const key = await entryKeyHere(page);
    await scrollThenClick(page, 1200, 'main a', 'Next');
    await expect(heading(page, 'Xion')).toBeVisible();
    await cardsShow(page);
    return key;
  }

  test('a wheel just after Back counts, so a reload and a rebuild return to where it went', async ({ page }) => {
    const key = await leaveForXion(page);
    await page.mouse.move(640, 450);
    // How long after the Back's popstate the page's last scroll came.
    await page.evaluate(() => {
      const w = window as unknown as { popAt?: number; lastScroll: number };
      w.lastScroll = -1;
      addEventListener('popstate', () => { w.popAt = performance.now(); }, { capture: true, once: true });
      addEventListener('scroll', () => { if (w.popAt !== undefined) w.lastScroll = performance.now() - w.popAt; }, { passive: true });
    });
    await page.goBack();
    // As soon as the browser has put the place back.
    await page.waitForFunction(() => Math.abs(window.scrollY - 1200) <= 1, null, { polling: 'raf' });
    await page.mouse.wheel(0, 300);
    await landsAt(page, 1500);
    const last = await page.evaluate(() => (window as unknown as { lastScroll: number }).lastScroll);
    expect(last, "the wheel's scroll ends inside the wait after Back, or this test can't tell").toBeLessThan(300);
    await expect.poll(() => savedY(page, key)).toBe(1500);

    await page.reload();
    await landsAt(page, 1500);
    await rebuild(page);
    await landsAt(page, 1500);
  });

  test('a page left alone after Back saves nothing new', async ({ page }) => {
    const key = await leaveForXion(page);
    const left = (await savedPlaces(page))[key];
    expect(left?.y).toBe(1200);
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await landsAt(page, 1200);
    await page.waitForTimeout(1000);
    expect((await savedPlaces(page))[key], 'the place saved as the page was left, untouched').toEqual(left);
  });

  test("a press, Tab or a wheel begun before the Back doesn't end the wait for the browser's restore", async ({ page }) => {
    const key = await leaveForXion(page);
    // Once the Back has committed; none of them scrolls the page, and Firefox's restore in steps does, 50 ms on.
    await page.evaluate(() => new Promise<void>(resolve => {
      const held = new WheelEvent('wheel', { deltaY: 200 });
      addEventListener('popstate', () => {
        setTimeout(() => {
          dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 640, clientY: 450 }));
          dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
          dispatchEvent(held);
        }, 20);
        setTimeout(() => { window.scrollTo(0, 1777); resolve(); }, 50);
      }, { once: true });
      history.back();
    }));
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await page.waitForTimeout(400);
    expect(await savedY(page, key)).toBe(1200);
  });

  test('a wheel just after a load counts too', async ({ page }) => {
    await page.mouse.move(640, 450);
    // How long after the first card showed the page's last scroll came.
    await page.addInitScript(() => {
      const w = window as unknown as { shownAt?: number; lastScroll: number };
      w.lastScroll = -1;
      new MutationObserver((_, observer) => {
        if (!document.querySelector('section[id] article[id]')) return;
        observer.disconnect();
        w.shownAt = performance.now();
      }).observe(document, { childList: true, subtree: true });
      addEventListener('scroll', () => { if (w.shownAt !== undefined) w.lastScroll = performance.now() - w.shownAt; }, { passive: true });
    });
    await page.goto(LEVEL);
    await page.waitForFunction(() => (window as unknown as { shownAt?: number }).shownAt !== undefined, null, { polling: 'raf' });
    await page.mouse.wheel(0, 300);
    await landsAt(page, 300);
    const last = await page.evaluate(() => (window as unknown as { lastScroll: number }).lastScroll);
    expect(last, "the wheel's scroll ends inside the wait after the load, or this test can't tell").toBeLessThan(300);
    const key = await entryKeyHere(page);
    await expect.poll(() => savedY(page, key)).toBe(300);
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
    await page.locator('.animate-drop-in').getByRole('option', { name: 'Eidos 7', exact: true }).click();
    await expect.poll(() => entryKeyHere(page)).not.toBe(first);
    const replaced = await entryKeyHere(page);
    // The router writes history at once and commits a moment later, when the place moves.
    await expect.poll(async () => (await savedPlaces(page))[replaced]?.y).toBe(3000);
    expect((await savedPlaces(page))[first], 'the replaced entry has gone').toBeUndefined();
  });

  test('nothing counts while the page loads', async ({ page }) => {
    await openLevel(page);
    const { release, seen } = await holdRoute(page, '**/api/levels/xion');
    await nextLink(page).click();
    await seen;
    await expect(page).toHaveURL(/\/levels\/xion$/);
    // The address changes before Xion renders: until its skeleton shows, a scroll lands on Eidos 7.
    await expect(page.locator('#skeleton-1')).toBeVisible();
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
    await expect(page.getByRole('heading', { name: CRASH_TITLE, exact: true })).toBeVisible();
    await expect(page.getByText(CRASH_MESSAGE)).toBeVisible();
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
    await expect(page.getByRole('heading', { name: CRASH_TITLE, exact: true })).toBeVisible();
    await expect(page.getByText(CRASH_MESSAGE)).toBeVisible();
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

// Where the browser can't restore the place itself (a page rebuilt: a reload, a Back from another
// site, a restored tab; or one whose content left memory), the app takes the reader back to it
// once the page's content is on screen: to the saved element at its distance from the top, else the
// offset. Input that can scroll first cancels it, and a short guard puts the place back if the
// browser's own late restore moves it to the top.
const WALKTHROUGH = '/walkthroughs/main-story/eye-of-the-hurricane';
const WALKTHROUGH_API = '**/api/walkthroughs/main-story/eye-of-the-hurricane';

async function openWalkthrough(page: Page) {
  await page.goto(WALKTHROUGH);
  await sectionsShow(page);
  await settle(page);
}

// It stays there: nothing the browser does after load moves it.
async function staysAt(page: Page, y: number) {
  await page.waitForTimeout(700);
  expect(Math.round(await page.evaluate(() => window.scrollY))).toBe(y);
}

// The walkthrough's thread, answered with 15 comments.
const COMMENTS = 2147000400;

// The function returned holds its next answers until their release, and says when the first of
// them has arrived.
async function stubThread(page: Page) {
  const { id } = (await (await page.request.get('/api/walkthroughs/main-story/eye-of-the-hurricane')).json()) as { id: number };
  const created = new Date().toISOString();
  const thread = Array.from({ length: 15 }, (_, i) => ({
    id: COMMENTS + i, content_type: 'walkthrough', content_id: id, parent_id: null,
    body: `E2E comment ${i}: ${'a few words of a comment '.repeat(12)}`, is_deleted: false, created_at: created, updated_at: created,
    user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [],
  }));
  let held: Promise<void> = Promise.resolve();
  let arrived = () => {};
  await page.route(`**/api/comments/walkthrough/${id}`, async route => {
    arrived();
    await held;
    await route.fulfill({ json: thread });
  });
  return () => {
    let release!: () => void;
    held = new Promise<void>(resolve => { release = resolve; });
    const seen = new Promise<void>(resolve => { arrived = resolve; });
    return { release, seen };
  };
}

// The walkthrough's Next link, followed with the DOM's click, which scrolls nothing first.
async function followNext(page: Page) {
  const title = await page.getByRole('heading', { level: 1 }).textContent();
  await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('main a')].find(a => a.textContent?.trim().startsWith('Next'))!.click());
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(title!);
}

test.describe('restoring', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("a rebuild returns a walkthrough to the reader's place", async ({ page }) => {
    await openWalkthrough(page);
    await fileInstead(page, await leaveAt(page, 3000), 3400);
    await rebuild(page);
    await landsAt(page, 3400);
    await staysAt(page, 3400);
  });

  test("a reload returns a walkthrough to the reader's place", async ({ page }) => {
    await openWalkthrough(page);
    await fileInstead(page, await leaveAt(page, 3000), 3400);
    await page.reload();
    await landsAt(page, 3400);
    await staysAt(page, 3400);
  });

  test('a rebuild returns Xion, filtered to NG+, to the place in that view', async ({ page }) => {
    await page.goto('/levels/xion');
    await cardsShow(page);
    await page.getByRole('button', { name: 'NG+', exact: true }).click();
    await settle(page);
    await fileInstead(page, await leaveAt(page, 2000), 2300);
    await rebuild(page);
    await expect(page.getByRole('button', { name: 'NG+', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await landsAt(page, 2300);
    await staysAt(page, 2300);
  });

  test('a rebuild returns a type page sorted A–Z to the place in that order', async ({ page }) => {
    await page.goto('/collectibles/documents');
    await cardsShow(page);
    await page.getByRole('button', { name: 'A–Z', exact: true }).click();
    await settle(page);
    await fileInstead(page, await leaveAt(page, 4000), 4400);
    await rebuild(page);
    await expect(page.getByRole('button', { name: 'A–Z', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await landsAt(page, 4400);
    await staysAt(page, 4400);
  });

  test('a rebuild returns a page full of images to the place', async ({ page }) => {
    await page.goto('/cosmetics/nano-suits');
    await cardsShow(page);
    await settle(page);
    await fileInstead(page, await leaveAt(page, 5000), 5400);
    await rebuild(page);
    await landsAt(page, 5400);
    await staysAt(page, 5400);
  });

  test('a rebuild returns a page with no loading state to the place', async ({ page }) => {
    await page.goto('/privacy');
    await settle(page);
    await fileInstead(page, await leaveAt(page, 1200), 1500);
    await rebuild(page);
    await landsAt(page, 1500);
    await staysAt(page, 1500);
  });

  test('a second Back after a rebuild returns that page to its place too', async ({ page }) => {
    await openWalkthrough(page);
    const first = await entryKeyHere(page);
    await scrollThenClick(page, 3000, 'main a', 'Next');
    await expect.poll(() => entryKeyHere(page)).not.toBe(first);
    await sectionsShow(page);
    await settle(page);
    await fileInstead(page, first, 3400);
    await fileInstead(page, await leaveAt(page, 2000), 2400);
    await rebuild(page);
    await landsAt(page, 2400);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${WALKTHROUGH}$`));
    await landsAt(page, 3400);
    await staysAt(page, 3400);
  });

  test('Back to a page whose content left memory returns to the place once it loads again', async ({ page }) => {
    await page.clock.install();
    await openWalkthrough(page);
    const first = await entryKeyHere(page);
    await scrollThenClick(page, 3000, 'main a', 'Next');
    await expect.poll(() => entryKeyHere(page)).not.toBe(first);
    await sectionsShow(page);
    // An hour on, TanStack has let the walkthrough's data go: the browser's own restore at Back
    // finds its short skeleton, which can't reach 3000.
    await page.clock.fastForward('01:01:00');
    const reloaded = page.waitForRequest(r => new URL(r.url()).pathname === '/api/walkthroughs/main-story/eye-of-the-hurricane');
    await page.goBack();
    await reloaded;
    await landsAt(page, 3000);
    await staysAt(page, 3000);
  });

  test('Back to a page still in memory whose thread left it returns to a place in the thread once it is in', async ({ page }) => {
    await page.clock.install();
    const hold = await stubThread(page);
    await openWalkthrough(page);
    const tenth = page.locator(`#comment-${COMMENTS + 10}`);
    await expect(tenth).toBeVisible();
    const y = await tenth.evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    const key = await leaveAt(page, y);
    const { a } = (await savedPlaces(page))[key];
    expect(a?.id, 'the place names a comment').toMatch(/^comment-/);
    await followNext(page);
    // Three quarters of an hour on, a hover over Previous fetches the walkthrough again, which
    // TanStack then keeps another hour; nothing fetches its thread, which goes at the hour.
    await page.clock.fastForward('45:00');
    const refetched = page.waitForResponse(r => new URL(r.url()).pathname === '/api/walkthroughs/main-story/eye-of-the-hurricane');
    await page.locator('main a').filter({ hasText: /^Previous/ }).hover();
    await refetched;
    await page.clock.fastForward('20:00');
    const { release, seen } = hold();
    await page.goBack();
    await seen;
    await sectionsShow(page);
    await expect(tenth, 'the thread is still out').not.toBeAttached();
    release();
    const atPlace = () => page.evaluate(({ id, dy }) => {
      const el = document.getElementById(id);
      return el ? Math.abs(el.getBoundingClientRect().top - dy) <= 1 : false;
    }, a!);
    await expect.poll(atPlace, { timeout: 10_000 }).toBe(true);
    await page.waitForTimeout(500);
    expect(await atPlace(), 'still there').toBe(true);
  });

  test('a link followed while the restore waits for the thread opens its page at the top, and keeps the place', async ({ page }) => {
    const hold = await stubThread(page);
    await openWalkthrough(page);
    const y = await page.locator(`#comment-${COMMENTS + 11}`).evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    const key = await leaveAt(page, y);
    const { y: savedAtFirst, a } = (await savedPlaces(page))[key];
    expect(a?.id, 'the place names a comment').toMatch(/^comment-/);
    const { release, seen } = hold();
    await rebuild(page);
    await seen;
    await sectionsShow(page);
    // The restore waits for the thread. The reader, who doesn't scroll, opens Main Story's list from
    // the navbar's menu: Previous and Next come from that list, so it is in memory and the page is
    // ready in its first commit, with no thread of its own to wait for.
    await expect(page.locator('main a').filter({ hasText: /^Next/ })).toBeAttached();
    await page.mouse.move(5, 700);
    await page.locator('nav').getByRole('link', { name: 'Walkthroughs', exact: true }).hover();
    await page.locator('nav').getByRole('link', { name: 'Main Story', exact: true }).click();
    await expect(page).toHaveURL(/\/walkthroughs\/main-story$/);
    await expect(page.locator('main a[href^="/walkthroughs/main-story/"]').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 'a list long enough to scroll').toBeGreaterThan(500);
    expect(await page.evaluate(() => window.scrollY), 'the list opens at its top').toBe(0);
    release();
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const kept = (await savedPlaces(page))[key];
    expect({ y: kept.y, a: kept.a }, "the walkthrough's place as it was").toEqual({ y: savedAtFirst, a });
  });

  // The walkthrough reloaded with its place in the thread and its load still out (an image the test
  // adds stands in for anything slow, such as its eager images on a slow connection); the reader
  // opens another page from the navbar before the thread is in. Chromium held the walkthrough's
  // offset for the end of its load and applied it to the page then on screen.
  async function leaveBeforeLoad(page: Page, open: () => Promise<void>) {
    const hold = await stubThread(page);
    await openWalkthrough(page);
    const y = await page.locator(`#comment-${COMMENTS + 11}`).evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    const key = await leaveAt(page, y);
    const saved = (await savedPlaces(page))[key];
    const thread = hold();
    let endLoad!: () => void;
    const held = new Promise<void>(resolve => { endLoad = resolve; });
    await page.route('**/e2e-held-load.png', async route => { await held; await route.fulfill({ status: 404, body: '' }); });
    await page.addInitScript(() => {
      (window as unknown as { held: HTMLImageElement }).held = Object.assign(document.createElement('img'), { src: '/e2e-held-load.png' });
    });
    await page.reload({ waitUntil: 'commit' });
    await thread.seen;
    await sectionsShow(page);
    await expect(page.locator('main a').filter({ hasText: /^Next/ })).toBeAttached();
    await page.mouse.move(5, 700);
    await open();
    expect(await page.evaluate(() => document.readyState !== 'complete'), 'the reloaded page is still loading').toBe(true);
    return { saved, thread, endLoad };
  }
  const openMainStory = async (page: Page) => {
    await page.locator('nav').getByRole('link', { name: 'Walkthroughs', exact: true }).hover();
    await page.locator('nav').getByRole('link', { name: 'Main Story', exact: true }).click();
    await expect(page).toHaveURL(/\/walkthroughs\/main-story$/);
    await expect(page.locator('main a[href^="/walkthroughs/main-story/"]').first()).toBeVisible();
  };
  const loadEnds = async (page: Page) => {
    await page.waitForFunction(() => document.readyState === 'complete');
    await page.waitForTimeout(400);
  };
  const offset = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

  test("a page opened before a reloaded page's load ends opens at its top, and stays there once it ends", async ({ page }) => {
    const { thread, endLoad } = await leaveBeforeLoad(page, () => openMainStory(page));
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 'a list long enough to scroll').toBeGreaterThan(500);
    expect(await offset(page), 'the list opens at its top').toBe(0);
    endLoad();
    await loadEnds(page);
    expect(await offset(page), 'still at its top once the load ends').toBe(0);
    thread.release();
  });

  test("a long page opened before a reloaded page's load ends stays at its top", async ({ page }) => {
    const { thread, endLoad } = await leaveBeforeLoad(page, async () => {
      await page.locator('nav').getByRole('link', { name: 'Collectibles', exact: true }).hover();
      await page.locator('nav').getByRole('link', { name: 'Documents', exact: true }).click();
      await expect(page).toHaveURL(/\/collectibles\/documents$/);
      await expect(page.locator('main article').first()).toBeVisible();
    });
    // Long enough to reach the walkthrough's offset, which Chromium applied as soon as it could.
    await page.waitForTimeout(600);
    expect(await offset(page), 'at its top while the load is out').toBe(0);
    endLoad();
    await loadEnds(page);
    expect(await offset(page), 'still at its top once the load ends').toBe(0);
    thread.release();
  });

  test("Back to a reloaded page left before its load ended returns to the reader's place", async ({ page }) => {
    const { saved, thread, endLoad } = await leaveBeforeLoad(page, () => openMainStory(page));
    endLoad();
    thread.release();
    await loadEnds(page);
    await page.goBack();
    await expect(heading(page, 'Eye of the Hurricane')).toBeVisible();
    await landsAt(page, saved.y);
    await page.waitForTimeout(500);
    expect(await offset(page), 'still there').toBe(saved.y);
  });

  test("a rebuild at another width lands on the element the place names, not the old offset", async ({ page }) => {
    await openWalkthrough(page);
    const key = await leaveAt(page, 4000);
    const { a } = (await savedPlaces(page))[key];
    expect(a, 'an anchor').toBeDefined();
    await page.setViewportSize({ width: 390, height: 844 });
    await rebuild(page);
    await expect.poll(() => page.evaluate(({ id, dy }) => {
      const el = document.getElementById(id);
      return el ? Math.abs(el.getBoundingClientRect().top - dy) <= 1 : false;
    }, a!), { timeout: 10_000 }).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).not.toBe(4000);
  });

  test("a rebuild at a phone's width returns the walkthrough to the place", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWalkthrough(page);
    await fileInstead(page, await leaveAt(page, 4000), 4400);
    await rebuild(page);
    await landsAt(page, 4400);
    await staysAt(page, 4400);
  });

  test('a rebuild whose place is in the comment thread lands on its comment once the thread loads', async ({ page }) => {
    const fx = readFixtures();
    const created = new Date().toISOString();
    const thread = Array.from({ length: 15 }, (_, i) => ({
      id: 2147000100 + i, content_type: 'walkthrough', content_id: fx.walkthroughId, parent_id: null,
      body: `E2E comment ${i}: ${'a few words of a comment '.repeat(12)}`, is_deleted: false, created_at: created, updated_at: created,
      user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [],
    }));
    let held: Promise<void> = Promise.resolve();
    await page.route(`**/api/comments/walkthrough/${fx.walkthroughId}`, async route => {
      await held;
      await route.fulfill({ json: thread });
    });
    const path = fx.walkthroughPath;
    await page.goto(path);
    const tenth = page.locator('#comment-2147000110');
    await expect(tenth).toBeVisible();
    await settle(page);
    const y = await tenth.evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    const key = await leaveAt(page, y);
    const { a } = (await savedPlaces(page))[key];
    expect(a?.id, 'the place names the comment at the top').toMatch(/^comment-/);

    let release!: () => void;
    held = new Promise<void>(resolve => { release = resolve; });
    await page.goto('about:blank');
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    release();
    await expect.poll(() => page.evaluate(({ id, dy }) => {
      const el = document.getElementById(id);
      return el ? Math.abs(el.getBoundingClientRect().top - dy) <= 1 : false;
    }, a!), { timeout: 10_000 }).toBe(true);
  });

  test("a place beyond the page's end when the content arrives is reached as the page grows", async ({ page }) => {
    await openWalkthrough(page);
    const key = await leaveAt(page, 3000);
    const end = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await fileInstead(page, key, end + 1500);
    // The rebuilt page grows by 3000 px, 800 ms after its sections show.
    await page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        const main = document.querySelector('main');
        if (!main || !document.querySelector('div.walkthrough-content[id]')) return;
        observer.disconnect();
        setTimeout(() => {
          const spacer = document.createElement('div');
          spacer.style.height = '3000px';
          main.append(spacer);
        }, 800);
      }).observe(document, { childList: true, subtree: true });
    });
    await rebuild(page);
    await landsAt(page, end + 1500);
  });

  test('on a phone, a place in the comments waits for Previous and Next, which land above them', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { id } = (await (await page.request.get('/api/walkthroughs/main-story/eye-of-the-hurricane')).json()) as { id: number };
    const created = new Date().toISOString();
    await page.route(`**/api/comments/walkthrough/${id}`, route => route.fulfill({
      json: Array.from({ length: 15 }, (_, i) => ({
        id: 2147000200 + i, content_type: 'walkthrough', content_id: id, parent_id: null,
        body: `E2E comment ${i}: ${'a few words of a comment '.repeat(12)}`, is_deleted: false, created_at: created, updated_at: created,
        user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [],
      })),
    }));
    await openWalkthrough(page);
    const tenth = page.locator('#comment-2147000210');
    await expect(tenth).toBeVisible();
    await expect(page.locator('main a').filter({ hasText: /^Previous/ })).toBeVisible();
    const y = await tenth.evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    const key = await leaveAt(page, y);
    const { a } = (await savedPlaces(page))[key];
    expect(a?.id).toBe('comment-2147000210');
    // No scroll anchoring to hide a landing made before the rows came in.
    await page.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => { document.documentElement.style.overflowAnchor = 'none'; });
    });
    await page.goto('about:blank');
    const { release, seen } = await holdRoute(page, '**/api/walkthroughs/main-story');
    await page.goBack();
    await seen;
    await expect(tenth).toBeVisible();
    await page.waitForTimeout(800);
    release();
    await expect(page.locator('main a').filter({ hasText: /^Previous/ })).toBeVisible();
    const atPlace = () => page.evaluate(({ id, dy }) => {
      const el = document.getElementById(id);
      return el ? Math.abs(el.getBoundingClientRect().top - dy) <= 1 : false;
    }, a!);
    await expect.poll(atPlace, { timeout: 10_000 }).toBe(true);
    await page.waitForTimeout(500);
    expect(await atPlace(), 'still there with the rows in').toBe(true);
  });

  test('at another width, a place in the comments waits for its comment, then lands on it', async ({ page }) => {
    const { id } = (await (await page.request.get('/api/walkthroughs/main-story/eye-of-the-hurricane')).json()) as { id: number };
    const created = new Date().toISOString();
    let held: Promise<void> = Promise.resolve();
    await page.route(`**/api/comments/walkthrough/${id}`, async route => {
      await held;
      await route.fulfill({
        json: Array.from({ length: 15 }, (_, i) => ({
          id: 2147000300 + i, content_type: 'walkthrough', content_id: id, parent_id: null,
          body: `E2E comment ${i}: ${'a few words of a comment '.repeat(12)}`, is_deleted: false, created_at: created, updated_at: created,
          user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [],
        })),
      });
    });
    await openWalkthrough(page);
    const tenth = page.locator('#comment-2147000310');
    await expect(tenth).toBeVisible();
    const y = await tenth.evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    const key = await leaveAt(page, y);
    const { a } = (await savedPlaces(page))[key];
    expect(a?.id).toBe('comment-2147000310');
    // Narrower, the old offset falls mid-walkthrough, well above the comments.
    await page.setViewportSize({ width: 390, height: 844 });
    let release!: () => void;
    held = new Promise<void>(resolve => { release = resolve; });
    await page.goto('about:blank');
    await page.goBack();
    await sectionsShow(page);
    await page.waitForTimeout(600);
    release();
    await expect.poll(() => page.evaluate(({ id, dy }) => {
      const el = document.getElementById(id);
      return el ? Math.abs(el.getBoundingClientRect().top - dy) <= 1 : false;
    }, a!), { timeout: 10_000 }).toBe(true);
  });

  test("a quick Back and Forward keeps the browser's own place for a page it still holds", async ({ page }) => {
    await openLevel(page);
    await scrollThenClick(page, 1500, 'main a', 'Next');
    await expect(heading(page, 'Xion')).toBeVisible();
    await cardsShow(page);
    await page.evaluate(() => new Promise<void>(resolve => {
      addEventListener('scroll', () => setTimeout(() => { history.back(); resolve(); }, 25), { once: true });
      window.scrollTo(0, 2400);
    }));
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await page.goForward();
    await expect(heading(page, 'Xion')).toBeVisible();
    await landsAt(page, 2400);
    await staysAt(page, 2400);
  });
});

test.describe('a saved place and the hash', () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  const OFFSET = 97;
  const sectionTop = (page: Page) => page.evaluate(() => {
    const el = document.getElementById('parking-tower');
    return el ? Math.round(el.getBoundingClientRect().top) : null;
  });

  test('a new visit to a #hash lands on the anchor, whatever an older entry saved', async ({ page }) => {
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
    await settle(page);
    await leaveAt(page, 6000);
    await page.goto('about:blank');
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
  });

  test("a rebuilt Back to a #hash entry returns to the reader's place, not the anchor", async ({ page }) => {
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
    await settle(page);
    await fileInstead(page, await leaveAt(page, 6000), 6400);
    await page.addInitScript(() => {
      const w = window as unknown as { appScrolls: unknown[] };
      w.appScrolls = [];
      const scrollTo = window.scrollTo.bind(window) as (...args: unknown[]) => void;
      window.scrollTo = ((...args: unknown[]) => { w.appScrolls.push(args); scrollTo(...args); }) as typeof window.scrollTo;
    });
    await rebuild(page);
    await landsAt(page, 6400);
    await staysAt(page, 6400);
    // The top first, which ends Firefox's own restore, then the place.
    expect(await page.evaluate(() => (window as unknown as { appScrolls: unknown[] }).appScrolls[0])).toEqual([0, 0]);
  });

  test('a #hash entry left at the top comes back at the top, not on the anchor', async ({ page }) => {
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
    await settle(page);
    const key = await entryKeyHere(page);
    await scrollAndWait(page, 0);
    expect(await savedY(page, key)).toBe(0);
    await rebuild(page);
    await cardsShow(page);
    await staysAt(page, 0);
  });

  test("with no Navigation API, a new visit to the address never takes an older visit's place", async ({ page }) => {
    // As in Safari before 26.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'navigation', { configurable: true, value: undefined });
    });
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
    await settle(page);
    await leaveAt(page, 6000);
    await page.goto('about:blank');
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
    await page.waitForTimeout(700);
    expect(await sectionTop(page)).toBe(OFFSET);
  });

  test('a rebuilt Back to a #hash entry with no saved place lands on the anchor', async ({ page }) => {
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
    await settle(page);
    const key = await leaveAt(page, 6000);
    // As an entry saved before this release, or with storage refused.
    await page.evaluate((key) => {
      const stored = JSON.parse(sessionStorage.getItem('sb_scroll')!);
      delete stored.entries[key];
      sessionStorage.setItem('sb_scroll', JSON.stringify(stored));
    }, key);
    await rebuild(page);
    await expect.poll(() => sectionTop(page)).toBe(OFFSET);
  });
});

// Leaves the walkthrough at 4000 and rebuilds it with its content held, then gives `act`
// the skeleton, lets the content in once the page has had the input, and says where the page
// ends up. Playwright's wheel doesn't wait for the page to get its event.
async function actDuringLoad(page: Page, act: () => Promise<void>) {
  await openWalkthrough(page);
  await fileInstead(page, await leaveAt(page, 4000), 3600);
  await page.addInitScript(() => {
    const w = window as unknown as { inputs: number };
    w.inputs = 0;
    for (const type of ['wheel', 'keydown', 'pointerdown', 'touchmove']) {
      addEventListener(type, () => { w.inputs += 1; }, { capture: true, passive: true });
    }
  });
  await page.goto('about:blank');
  const { release, seen } = await holdRoute(page, WALKTHROUGH_API);
  await page.goBack();
  await seen;
  await page.mouse.move(640, 450);
  await act();
  await expect.poll(() => page.evaluate(() => (window as unknown as { inputs: number }).inputs)).toBeGreaterThan(0);
  release();
  await sectionsShow(page);
  await page.waitForTimeout(800);
  return Math.round(await page.evaluate(() => window.scrollY));
}

// Chromium lands the first Back or Forward within a document after its load on the entry's #hash,
// where Firefox and WebKit restore the reader's place; the app puts it right.
test.describe("Chrome's landing on the anchor", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  const sectionTop = (page: Page) => page.evaluate(() => {
    const el = document.getElementById('parking-tower');
    return el ? Math.round(el.getBoundingClientRect().top) : null;
  });

  async function leaveAnchoredEntry(page: Page) {
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(97);
    await settle(page);
    await leaveAt(page, 6000);
    await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('main a')].find(a => a.textContent?.trim().startsWith('Next'))!.click());
    await expect(heading(page, 'Xion')).toBeVisible();
  }

  test("Back to a #hash entry returns to the reader's place, not the anchor", async ({ page }) => {
    await leaveAnchoredEntry(page);
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await landsAt(page, 6000);
    await staysAt(page, 6000);
  });

  // Chromium's landing put the next Tab's start on the anchor, thousands of pixels from the place.
  test("after Back to a #hash entry is put right, the next Tab starts at the reader's place", async ({ page }) => {
    await leaveAnchoredEntry(page);
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await landsAt(page, 6000);
    await staysAt(page, 6000);
    await tabStartsHere(page);
  });

  test('a place reached by the wheel before leaving is still put right on Back', async ({ page }) => {
    await page.goto(`${LEVEL}#parking-tower`);
    await expect.poll(() => sectionTop(page)).toBe(97);
    await settle(page);
    // The reader's own input, before the Back, counts for nothing then.
    await page.mouse.move(640, 450);
    await page.mouse.wheel(0, 1500);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(2000);
    await page.waitForTimeout(500);
    const place = await page.evaluate(() => window.scrollY);
    const key = await entryKeyHere(page);
    await expect.poll(() => savedY(page, key)).toBe(place);
    await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('main a')].find(a => a.textContent?.trim().startsWith('Next'))!.click());
    await expect(heading(page, 'Xion')).toBeVisible();
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await landsAt(page, place);
  });

  test("an anchor near the page's end, where Chromium's landing stops at the bottom, is put right too", async ({ page }) => {
    // Tall enough that the walkthrough's last sections land past the page's end.
    await page.setViewportSize({ width: 1280, height: 1800 });
    await openWalkthrough(page);
    const id = await page.evaluate(() => {
      const end = document.documentElement.scrollHeight - window.innerHeight;
      const sections = [...document.querySelectorAll<HTMLElement>('div.walkthrough-content[id]')].reverse();
      return sections.find(el => el.getBoundingClientRect().top + window.scrollY - 97 > end + 20)?.id ?? null;
    });
    expect(id, 'a section whose landing is past the end').not.toBeNull();
    await page.goto('about:blank');
    await page.goto(`${WALKTHROUGH}#${id}`);
    await sectionsShow(page);
    const atEnd = () => page.evaluate(() => Math.abs(window.scrollY - (document.documentElement.scrollHeight - window.innerHeight)) <= 1);
    await expect.poll(atEnd).toBe(true);
    await settle(page);
    await leaveAt(page, 3000);
    const title = await page.getByRole('heading', { level: 1 }).textContent();
    await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('main a')].find(a => a.textContent?.trim().startsWith('Next'))!.click());
    // The next walkthrough on screen, so the Back below is a navigation of its own.
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(title!);
    await sectionsShow(page);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${WALKTHROUGH}#${id}$`));
    await landsAt(page, 3000);
  });

  test('a link to the address already open lands on its anchor, not back at the reader\'s place', async ({ page }) => {
    await openLevel(page);
    // A Contents jump gives the entry its hash without telling the router, so the link below
    // brings the router a new location.
    await page.locator('aside a[href="#parking-tower"]').click();
    await expect.poll(() => sectionTop(page)).toBe(97);
    await settle(page);
    await leaveAt(page, 6000);
    // A plain link to the same address, as the privacy policy's are: the browser replaces the
    // entry and fires popstate, but it isn't a Back or Forward. Pressed for real and on screen, so
    // nothing scrolls it into view: from a script's click the browser's landing comes before React
    // commits, and is saved over the place.
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.href = '#parking-tower';
      link.id = 'same-address';
      link.textContent = 'Parking Tower';
      link.style.cssText = 'position: fixed; top: 200px; left: 400px; z-index: 100; background: white';
      document.body.append(link);
    });
    await page.locator('#same-address').click();
    await expect.poll(() => sectionTop(page)).toBe(97);
    await page.waitForTimeout(600);
    expect(await sectionTop(page)).toBe(97);
  });

  test('with no Navigation API, a fragment link an earlier entry shares lands on its section', async ({ page }) => {
    // As in Safari before 26.2: a fragment link's entry has no state, so it is filed under its
    // address, which the same link followed earlier in the tab shares.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'navigation', { configurable: true, value: undefined });
    });
    await page.goto('/privacy');
    await settle(page);
    const cookies = () => page.evaluate(() => Math.round(document.getElementById('cookies')!.getBoundingClientRect().top));
    // The privacy policy's On this page links are plain fragment links.
    const follow = () => page.evaluate(() => (document.querySelector('a[href="#cookies"]') as HTMLAnchorElement).click());
    await follow();
    await expect.poll(cookies).toBe(97);
    await settle(page);
    expect(await entryKeyHere(page)).toBe('e:/privacy#cookies');
    await leaveAt(page, 1500);
    await page.locator('footer').getByRole('link', { name: 'Privacy', exact: true }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await settle(page);
    await follow();
    await expect.poll(cookies).toBe(97);
    await page.waitForTimeout(600);
    expect(await cookies()).toBe(97);
  });

  test('after a later Back, which Chromium restores itself, a scroll onto the anchor stays there', async ({ page }) => {
    await leaveAnchoredEntry(page);
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await landsAt(page, 6000);
    await settle(page);
    await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('main a')].find(a => a.textContent?.trim().startsWith('Next'))!.click());
    await expect(heading(page, 'Xion')).toBeVisible();
    // Two frames into the next Back, a scroll the app sees no input for (a drag of an overlay
    // scrollbar, find in page) reaches the anchor's landing: nothing waits to put it right.
    await page.evaluate(() => addEventListener('popstate', () => requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.getElementById('parking-tower')!;
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(el).scrollMarginTop)));
    })), { once: true }));
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await page.waitForTimeout(600);
    expect(await sectionTop(page)).toBe(97);
  });

  test('a scroll the reader begins as Back lands leaves the landing alone', async ({ page }) => {
    await leaveAnchoredEntry(page);
    // The reader's wheel as Back lands, before the first frame (a page's own event, which scrolls nothing).
    await page.evaluate(() => addEventListener('popstate', () => dispatchEvent(new WheelEvent('wheel', { deltaY: 100 })), { once: true }));
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await page.waitForTimeout(600);
    expect(await sectionTop(page), "Chromium's landing on the anchor stands").toBe(97);
  });
});

// A link to a comment lands it centred and lit for 2 s (CommentSection). A Back, Forward or reload
// to that entry returns to the reader's place instead, whenever the thread comes in, and lights
// nothing; a typed fragment and an entry with no saved place still land on the comment, lit.
const LIT = `comment-${COMMENTS + 6}`;
const OTHER = `comment-${COMMENTS + 11}`;

// Every comment lit from document start, read and emptied by the function returned.
async function recordLit(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { lit: string[] };
    w.lit = [];
    const note = (el: Element) => {
      if (el.id.startsWith('comment-') && el.classList.contains('ring-2')) w.lit.push(el.id);
    };
    new MutationObserver(records => {
      for (const r of records) {
        if (r.type === 'attributes') note(r.target as Element);
        for (const node of r.addedNodes) {
          if (node instanceof Element) [node, ...node.querySelectorAll('[id^="comment-"]')].forEach(note);
        }
      }
    }).observe(document, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
  });
  return () => page.evaluate(() => {
    const w = window as unknown as { lit: string[] };
    const lit = w.lit;
    w.lit = [];
    return lit;
  });
}

// How far centring the element would move the page: within a pixel once it is centred.
const centringMoves = (el: Locator) => el.evaluate(el => {
  const before = window.scrollY;
  el.scrollIntoView({ behavior: 'instant', block: 'center' });
  const moved = Math.abs(window.scrollY - before);
  window.scrollTo({ top: before, behavior: 'instant' });
  return moved;
});

test.describe('a link to a comment', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // Opens the walkthrough at the lit comment, as a shared link does, and leaves the place at `y`.
  async function openAtComment(page: Page, y: number) {
    await page.goto(`${WALKTHROUGH}#${LIT}`);
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    await settle(page);
    return leaveAt(page, y);
  }

  test("Back with the thread in memory returns to the reader's place and lights nothing", async ({ page }) => {
    await stubThread(page);
    const takeLit = await recordLit(page);
    await openAtComment(page, 3000);
    await followNext(page);
    await takeLit();
    await page.goBack();
    await sectionsShow(page);
    await landsAt(page, 3000);
    await staysAt(page, 3000);
    expect(await takeLit(), 'nothing lit').toEqual([]);
  });

  test('Back with the thread fetched again returns to the place at once, and lights nothing once the thread is in', async ({ page }) => {
    await page.clock.install();
    const hold = await stubThread(page);
    const takeLit = await recordLit(page);
    await openAtComment(page, 3000);
    await followNext(page);
    // An hour on, TanStack has let the walkthrough and its thread go.
    await page.clock.fastForward('01:01:00');
    await takeLit();
    const { release, seen } = hold();
    await page.goBack();
    await seen;
    await landsAt(page, 3000, 'well before the 5 s a restore waits for late content', 3000);
    await expect(page.locator(`#${LIT}`), 'the thread is still out').not.toBeAttached();
    release();
    await expect(page.locator(`#${LIT}`)).toBeAttached();
    await staysAt(page, 3000);
    expect(await takeLit(), 'nothing lit').toEqual([]);
  });

  test('Back with the thread fetched again keeps the top as a place if the reader goes there before the thread is in', async ({ page }) => {
    await page.clock.install();
    const hold = await stubThread(page);
    await openAtComment(page, 3000);
    await followNext(page);
    await page.clock.fastForward('01:01:00');
    const { release, seen } = hold();
    await page.goBack();
    await seen;
    await landsAt(page, 3000);
    await settle(page);
    const key = await entryKeyHere(page);
    // Back at the reader's place, nothing waits for the comment: the top is their place too.
    await scrollAndWait(page, 0);
    await expect.poll(() => savedY(page, key), 'the top is their place').toBe(0);
    release();
    await expect(page.locator(`#${LIT}`)).toBeAttached();
    expect(await savedY(page, key), 'still the top').toBe(0);
  });

  test('Back with only the thread let go returns to a place in it once it is in, and lights nothing', async ({ page }) => {
    await page.clock.install();
    const hold = await stubThread(page);
    const takeLit = await recordLit(page);
    await page.goto(`${WALKTHROUGH}#${LIT}`);
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    await settle(page);
    // A place in the thread, which the page without it can't reach.
    const y = await page.locator(`#${OTHER}`).evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    const key = await leaveAt(page, y);
    const { a } = (await savedPlaces(page))[key];
    expect(a?.id, 'the place names a comment').toMatch(/^comment-/);
    await followNext(page);
    // Three quarters of an hour on, a hover over Previous fetches the walkthrough again, which
    // TanStack then keeps another hour; nothing fetches its thread, which goes at the hour.
    await page.clock.fastForward('45:00');
    const refetched = page.waitForResponse(r => new URL(r.url()).pathname === '/api/walkthroughs/main-story/eye-of-the-hurricane');
    await page.locator('main a').filter({ hasText: /^Previous/ }).hover();
    await refetched;
    await page.clock.fastForward('20:00');
    await takeLit();
    const { release, seen } = hold();
    await page.goBack();
    await seen;
    await sectionsShow(page);
    await expect(page.locator(`#${LIT}`), 'the thread is still out').not.toBeAttached();
    release();
    const atPlace = () => page.evaluate(({ id, dy }) => {
      const el = document.getElementById(id);
      return el ? Math.abs(el.getBoundingClientRect().top - dy) <= 1 : false;
    }, a!);
    await expect.poll(atPlace, { timeout: 10_000 }).toBe(true);
    await page.waitForTimeout(500);
    expect(await atPlace(), 'still there').toBe(true);
    expect(await takeLit(), 'nothing lit').toEqual([]);
  });

  for (const [name, again] of [
    ['a rebuilt Back', rebuild],
    ['a reload', (page: Page) => page.reload()],
  ] as const) {
    test(`${name} returns to the place and lights nothing once the thread is in`, async ({ page }) => {
      const hold = await stubThread(page);
      const takeLit = await recordLit(page);
      await fileInstead(page, await openAtComment(page, 3000), 3400);
      const { release, seen } = hold();
      await again(page);
      await seen;
      await landsAt(page, 3400, 'well before the 5 s a restore waits for late content', 3000);
      release();
      await expect(page.locator(`#${LIT}`)).toBeAttached();
      await staysAt(page, 3400);
      expect(await takeLit(), 'nothing lit').toEqual([]);
    });
  }

  test('a reader who scrolls while the thread loads keeps their place', async ({ page }) => {
    const hold = await stubThread(page);
    const takeLit = await recordLit(page);
    await page.goto(`${WALKTHROUGH}#${LIT}`);
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    await settle(page);
    // A place in the thread, so the restore waits for it.
    const y = await page.locator(`#${OTHER}`).evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - 120));
    await leaveAt(page, y);
    // No scroll anchoring to move the page as the thread comes in.
    await page.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => { document.documentElement.style.overflowAnchor = 'none'; });
      const w = window as unknown as { wheels: number };
      w.wheels = 0;
      addEventListener('wheel', () => { w.wheels += 1; }, { capture: true, passive: true });
    });
    const { release, seen } = hold();
    await rebuild(page);
    await seen;
    await sectionsShow(page);
    await page.mouse.move(640, 450);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => (window as unknown as { wheels: number }).wheels)).toBeGreaterThan(0);
    await settle(page);
    const at = Math.round(await page.evaluate(() => window.scrollY));
    release();
    await expect(page.locator(`#${LIT}`)).toBeAttached();
    await staysAt(page, at);
    expect(await takeLit(), 'nothing lit').toEqual([]);
  });

  test('a typed fragment to a second comment lands on it, lit', async ({ page }) => {
    await stubThread(page);
    await page.goto(`${WALKTHROUGH}#${LIT}`);
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    await settle(page);
    // A fragment navigation the browser makes: its entry has no key of React Router's, as the
    // visit's first hasn't. Chromium's own landing on the anchor comes after the app centres it.
    await page.goto(`${WALKTHROUGH}#${OTHER}`);
    const other = page.locator(`#${OTHER}`);
    await expect(other).toHaveClass(/ring-2/);
    await expect(other).toBeInViewport();
  });

  for (const [name, back] of [
    ['Back from the next page', async (page: Page) => { await followNext(page); await page.goBack(); }],
    ['a reload', async (page: Page) => { await page.reload(); }],
  ] as const) {
    test(`${name} after a shared link's comment lands, with no scroll, returns to the landing and lights nothing`, async ({ page }) => {
      await stubThread(page);
      const takeLit = await recordLit(page);
      // When the walkthrough shows and when its comment lights.
      await page.addInitScript((id) => {
        const w = window as unknown as { shownAt?: number; litAt?: number };
        new MutationObserver(() => {
          if (w.shownAt === undefined && document.querySelector('div.walkthrough-content[id]')) w.shownAt = performance.now();
          if (w.litAt === undefined && document.getElementById(id)?.classList.contains('ring-2')) w.litAt = performance.now();
        }).observe(document, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
      }, LIT);
      await page.goto(`${WALKTHROUGH}#${LIT}`);
      await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
      const { shownAt, litAt } = await page.evaluate(() => {
        const w = window as unknown as { shownAt: number; litAt: number };
        return { shownAt: w.shownAt, litAt: w.litAt };
      });
      expect(litAt - shownAt, 'the comment lands in the quiet after the load, where its scroll counts for nothing').toBeLessThan(250);
      const landed = Math.round(await page.evaluate(() => window.scrollY));
      const key = await entryKeyHere(page);
      await expect.poll(() => savedY(page, key), 'the landing is the reader\'s place').toBe(landed);
      await takeLit();
      await back(page);
      await sectionsShow(page);
      await landsAt(page, landed);
      await staysAt(page, landed);
      expect(await takeLit(), 'nothing lit').toEqual([]);
    });
  }

  test("a reload from the top before a shared link's comment has landed still lands on it, lit", async ({ page }) => {
    const hold = await stubThread(page);
    const { release, seen } = hold();
    await page.goto(`${WALKTHROUGH}#${LIT}`);
    await seen;
    await sectionsShow(page);
    await settle(page);
    const key = await entryKeyHere(page);
    // Back at the top, as a pull to refresh gets there, before the comment is in.
    await scrollAndWait(page, 1000);
    await scrollAndWait(page, 0);
    await page.waitForTimeout(400);
    expect(await savedY(page, key), "no place of the reader's own").toBeUndefined();
    await page.reload();
    await sectionsShow(page);
    release();
    const lit = page.locator(`#${LIT}`);
    await expect(lit).toHaveClass(/ring-2/);
    expect(await centringMoves(lit)).toBeLessThanOrEqual(1);
  });

  test('an entry with no saved place still lands on its comment, lit', async ({ page }) => {
    const hold = await stubThread(page);
    const key = await openAtComment(page, 3000);
    // As an entry saved before this release, or with storage refused.
    await page.evaluate((key) => {
      const stored = JSON.parse(sessionStorage.getItem('sb_scroll')!);
      delete stored.entries[key];
      sessionStorage.setItem('sb_scroll', JSON.stringify(stored));
    }, key);
    const { release, seen } = hold();
    await rebuild(page);
    await seen;
    await sectionsShow(page);
    release();
    const lit = page.locator(`#${LIT}`);
    await expect(lit).toHaveClass(/ring-2/);
    expect(await centringMoves(lit)).toBeLessThanOrEqual(1);
  });
});

// The bell's links to comments: each makes an entry with React Router's own key, and one followed
// from another page opens the walkthrough at its top while the thread loads.
test.describe("the bell's links to comments", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  let ip: string;
  let user: TestUser;

  test.beforeEach(async ({ page, context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    user = makeUser(readFixtures().token, 'bell');
    await apiRegister(page, user, ip);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
  });

  test.afterEach(async ({ page }) => {
    await apiDeleteUser(page, user, ip);
  });

  // Answers the bell with replies to the lit comment and the other one, whose hover warms the thread.
  async function stubBell(page: Page) {
    const { id: walkthrough } = (await (await page.request.get('/api/walkthroughs/main-story/eye-of-the-hurricane')).json()) as { id: number };
    const at = new Date().toISOString();
    const reply = (id: number, label: string) => ({
      id, type: 'comment_reply', actor_username: 'e2e_someone', label, url: `${WALKTHROUGH}#comment-${id}`,
      content_type: 'walkthrough', content_id: walkthrough, is_read: false, created_at: at,
    });
    const items = [
      reply(COMMENTS + 6, 'the first comment'),
      reply(COMMENTS + 11, 'the second comment'),
      reply(COMMENTS + 14, 'the last comment'),
      // A reply deleted since: the thread leaves it out.
      reply(COMMENTS + 99, 'a deleted reply'),
      { ...reply(COMMENTS + 98, 'a section since renamed'), url: `${WALKTHROUGH}#no-such-section` },
    ];
    await page.route('**/api/notifications', route => route.fulfill({ json: { items, unread_count: items.length } }));
    await page.route('**/api/notifications/*/read', route => route.fulfill({ status: 204 }));
  }
  const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ });

  test("Back between links to two comments on the open page returns to the reader's place and lights nothing", async ({ page }) => {
    await stubThread(page);
    await stubBell(page);
    const takeLit = await recordLit(page);
    // When the second comment's ring goes on and off.
    await page.addInitScript((id) => {
      const w = window as unknown as { ring: { on?: number; off?: number } };
      w.ring = {};
      new MutationObserver(() => {
        const lit = document.getElementById(id)?.classList.contains('ring-2');
        if (lit && w.ring.on === undefined) w.ring.on = performance.now();
        if (!lit && w.ring.on !== undefined && w.ring.off === undefined) w.ring.off = performance.now();
      }).observe(document, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
    }, OTHER);
    await page.goto(WALKTHROUGH);
    await sectionsShow(page);
    await settle(page);
    await bell(page).click();
    await page.getByRole('link', { name: /on the first comment/ }).click();
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    await settle(page);
    await leaveAt(page, 3000);
    await bell(page).click();
    await page.getByRole('link', { name: /on the second comment/ }).click();
    await expect(page.locator(`#${OTHER}`)).toHaveClass(/ring-2/);
    await takeLit();
    const backAt = await page.evaluate(() => performance.now());
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#${LIT}`);
    await landsAt(page, 3000);
    await staysAt(page, 3000);
    expect(await takeLit(), 'nothing lit').toEqual([]);
    // The second comment's ring goes with the Back, not 2 s after it lit.
    const ring = await page.evaluate(() => {
      const r = (window as unknown as { ring: { on: number; off: number } }).ring;
      return { on: r.on, off: r.off };
    });
    expect(backAt - ring.on, 'Back comes well inside the ring\'s 2 s').toBeLessThan(1000);
    expect(ring.off - backAt, 'the ring goes with the Back').toBeLessThan(500);
  });

  test('Back to the comment a link opened from another page returns there and lights nothing', async ({ page }) => {
    const hold = await stubThread(page);
    await stubBell(page);
    const takeLit = await recordLit(page);
    await openLevel(page);
    await scrollAndWait(page, 2000);
    const { release, seen } = hold();
    await bell(page).click();
    await page.getByRole('link', { name: /on the first comment/ }).click();
    await seen;
    await sectionsShow(page);
    release();
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    // The landing is the reader's place, though they don't scroll.
    const centred = Math.round(await page.evaluate(() => window.scrollY));
    const key = await entryKeyHere(page);
    await expect.poll(() => savedY(page, key)).toBe(centred);
    await followNext(page);
    await takeLit();
    await page.goBack();
    await sectionsShow(page);
    await landsAt(page, centred);
    await staysAt(page, centred);
    expect(await takeLit(), 'nothing lit').toEqual([]);
  });

  test("a Forward the browser puts back at the top, after the comment lands off screen, keeps the top as no place", async ({ page }) => {
    const hold = await stubThread(page);
    await stubBell(page);
    await openLevel(page);
    await scrollAndWait(page, 2000);
    const { release, seen } = hold();
    await bell(page).click();
    await page.getByRole('link', { name: /on the first comment/ }).click();
    await seen;
    await sectionsShow(page);
    const key = await entryKeyHere(page);
    // Back before the thread is in, from the top: the entry keeps no place. The thread lands meanwhile.
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    const answered = page.waitForResponse(r => new URL(r.url()).pathname.startsWith('/api/comments/walkthrough/'));
    release();
    await (await answered).finished();
    expect(await savedY(page, key), 'no place yet').toBeUndefined();
    // The page load's second Back or Forward: the app lands the comment inside popstate, and
    // Chromium then puts back the entry's own offset.
    await page.goForward();
    await sectionsShow(page);
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    expect(Math.round(await page.evaluate(() => window.scrollY)), 'the browser put back the top').toBe(0);
    await settle(page);
    expect(await savedY(page, key), "the top is no place of the reader's").toBeUndefined();
    // The comment hasn't landed for the reader, so the top still forgets any place they make.
    await leaveAt(page, 1000);
    await scrollAndWait(page, 0);
    await expect.poll(() => savedY(page, key), "the top is no place of the reader's").toBeUndefined();
    await page.reload();
    await sectionsShow(page);
    const lit = page.locator(`#${LIT}`);
    await expect(lit).toHaveClass(/ring-2/);
    expect(await centringMoves(lit)).toBeLessThanOrEqual(1);
  });

  test("that Forward keeps the top as no place when the reader's input ends the wait before the browser puts it back", async ({ page }) => {
    const hold = await stubThread(page);
    await stubBell(page);
    await openLevel(page);
    await scrollAndWait(page, 2000);
    const { release, seen } = hold();
    await bell(page).click();
    await page.getByRole('link', { name: /on the first comment/ }).click();
    await seen;
    await sectionsShow(page);
    const key = await entryKeyHere(page);
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    const answered = page.waitForResponse(r => new URL(r.url()).pathname.startsWith('/api/comments/walkthrough/'));
    release();
    await (await answered).finished();
    // The reader's wheel in popstate, once the app has landed the comment: a page's own event,
    // which ends the wait and scrolls nothing.
    await page.evaluate((id) => addEventListener('popstate', () => {
      const r = document.getElementById(id)?.getBoundingClientRect();
      (window as unknown as { landedAtWheel: boolean }).landedAtWheel = !!r && r.bottom > 0 && r.top < innerHeight;
      dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    }, { once: true }), LIT);
    await page.goForward();
    await sectionsShow(page);
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    expect(await page.evaluate(() => (window as unknown as { landedAtWheel: boolean }).landedAtWheel), 'the comment had landed').toBe(true);
    expect(Math.round(await page.evaluate(() => window.scrollY)), 'the browser put back the top').toBe(0);
    await settle(page);
    expect(await savedY(page, key), "the top is no place of the reader's").toBeUndefined();
    await page.reload();
    await sectionsShow(page);
    const lit = page.locator(`#${LIT}`);
    await expect(lit).toHaveClass(/ring-2/);
    expect(await centringMoves(lit)).toBeLessThanOrEqual(1);
  });

  test("a link to a comment at the page's end, which moves nothing, saves the landing as the reader's place", async ({ page }) => {
    await stubThread(page);
    await stubBell(page);
    await page.goto(WALKTHROUGH);
    await sectionsShow(page);
    await expect(page.locator(`#comment-${COMMENTS + 14}`), 'the thread is in').toBeAttached();
    await settle(page);
    const bottom = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await leaveAt(page, bottom);
    await bell(page).click();
    await page.getByRole('link', { name: /on the last comment/ }).click();
    await expect(page.locator(`#comment-${COMMENTS + 14}`)).toHaveClass(/ring-2/);
    expect(Math.round(await page.evaluate(() => window.scrollY)), 'the landing moved nothing').toBe(bottom);
    const key = await entryKeyHere(page);
    await expect.poll(() => savedY(page, key), "the landing is the reader's place").toBe(bottom);
  });

  test("a link to a comment the thread doesn't hold saves any place but the top", async ({ page }) => {
    await stubThread(page);
    await stubBell(page);
    await openLevel(page);
    await scrollAndWait(page, 2000);
    await bell(page).click();
    await page.getByRole('link', { name: /on a deleted reply/ }).click();
    await sectionsShow(page);
    await expect(page.locator(`#${LIT}`), 'the thread is in').toBeAttached();
    const key = await entryKeyHere(page);
    // A scroll with no input (find in page, Tab, an overlay scrollbar) is the reader's place at once.
    await scrollAndWait(page, 3000);
    await expect.poll(() => savedY(page, key)).toBe(3000);
    // The top isn't, while the comment hasn't landed: a return from there goes where the link went.
    await scrollAndWait(page, 0);
    await expect.poll(() => savedY(page, key), "no place of the reader's own").toBeUndefined();
  });

  test("a link to a section the page doesn't have keeps its top as the reader's place", async ({ page }) => {
    await stubThread(page);
    await stubBell(page);
    await openLevel(page);
    await scrollAndWait(page, 2000);
    await bell(page).click();
    const link = page.getByRole('link', { name: /on a section since renamed/ });
    // The hover warms the walkthrough, so the click shows it in its first commit.
    const warmed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/walkthroughs/main-story/eye-of-the-hurricane');
    await link.hover();
    await (await warmed).finished();
    await link.click();
    await sectionsShow(page);
    const key = await entryKeyHere(page);
    // Only a comment lands after its page's first ready commit; this link's top is a place like any.
    await expect.poll(() => savedY(page, key)).toBe(0);
  });

  test("once the comment a link opened has landed, the top is the reader's place again", async ({ page }) => {
    const hold = await stubThread(page);
    await stubBell(page);
    await openLevel(page);
    await scrollAndWait(page, 2000);
    const { release, seen } = hold();
    await bell(page).click();
    await page.getByRole('link', { name: /on the first comment/ }).click();
    await seen;
    await sectionsShow(page);
    release();
    await expect(page.locator(`#${LIT}`)).toHaveClass(/ring-2/);
    const key = await entryKeyHere(page);
    await scrollAndWait(page, 0);
    await expect.poll(() => savedY(page, key)).toBe(0);
  });

  test('a reload before the comment a link opens has landed still lands on the comment, lit', async ({ page }) => {
    const hold = await stubThread(page);
    await stubBell(page);
    await openLevel(page);
    await scrollAndWait(page, 2000);
    const { release, seen } = hold();
    await bell(page).click();
    const link = page.getByRole('link', { name: /on the first comment/ });
    // The hover warms the walkthrough, so the click shows it in its first commit, and asks for its
    // thread, which is held.
    const warmed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/walkthroughs/main-story/eye-of-the-hurricane');
    await link.hover();
    await (await warmed).finished();
    await seen;
    await link.click();
    await sectionsShow(page);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await savedY(page, await entryKeyHere(page)), 'the top it opened at is no place of the reader\'s').toBeUndefined();
    await page.reload();
    await sectionsShow(page);
    release();
    const lit = page.locator(`#${LIT}`);
    await expect(lit).toHaveClass(/ring-2/);
    expect(await centringMoves(lit)).toBeLessThanOrEqual(1);
  });
});

test.describe('input before the restore', () => {
  test.use({ viewport: { width: 1280, height: 900 } });


  for (const [name, act] of [
    ['a wheel', (page: Page) => page.mouse.wheel(0, 300)],
    ['PageDown', (page: Page) => page.keyboard.press('PageDown')],
    ['Space', (page: Page) => page.keyboard.press(' ')],
    // A link takes only Enter, so Space on the navbar's logo scrolls the page.
    ['Space on a link', async (page: Page) => { await page.keyboard.press('Tab'); await page.keyboard.press(' '); }],
    ['ArrowDown', (page: Page) => page.keyboard.press('ArrowDown')],
    ["the middle button's autoscroll", async (page: Page) => { await page.mouse.down({ button: 'middle' }); await page.mouse.up({ button: 'middle' }); }],
  ] as const) {
    test(`${name} while the page loads cancels the restore`, async ({ page }) => {
      expect(await actDuringLoad(page, () => act(page))).not.toBe(3600);
    });
  }

  for (const [name, act] of [
    ['a press on the page', (page: Page) => page.mouse.click(640, 450)],
    ['Tab', (page: Page) => page.keyboard.press('Tab')],
    ['Shift', (page: Page) => page.keyboard.press('Shift')],
  ] as const) {
    test(`${name} while the page loads leaves the restore to land`, async ({ page }) => {
      expect(await actDuringLoad(page, () => act(page))).toBe(3600);
    });
  }

  test('a restore cancelled during the load leaves the place where the reader then is', async ({ page }) => {
    const at = await actDuringLoad(page, () => page.mouse.wheel(0, 300));
    expect(at).not.toBe(3600);
    // Noted once the content has settled, though the reader doesn't scroll again.
    await expect.poll(async () => savedY(page, await entryKeyHere(page))).toBe(at);
  });

  // A rebuild that lands on its place, with an input made while the page loads that a busy page
  // hands on only after the landing. Gives the entry and where the page is once the input is in.
  async function lateAfterLanding(page: Page, kind: 'wheel' | 'PageDown') {
    await openWalkthrough(page);
    const key = await leaveAt(page, 4000);
    await fileInstead(page, key, 3600);
    await page.goto('about:blank');
    const { release, seen } = await holdRoute(page, WALKTHROUGH_API);
    await page.goBack();
    await seen;
    await page.evaluate((kind) => {
      (window as unknown as { held: Event }).held = kind === 'wheel'
        ? new WheelEvent('wheel', { deltaY: 200 }) : new KeyboardEvent('keydown', { key: kind });
    }, kind);
    release();
    await landsAt(page, 3600);
    const at = await page.evaluate(() => {
      dispatchEvent((window as unknown as { held: Event }).held);
      return Math.round(window.scrollY);
    });
    return { key, at };
  }

  test("a wheel begun before the landing but reaching the page after it leaves the landing, and the wheel's scroll stands", async ({ page }) => {
    const { key, at } = await lateAfterLanding(page, 'wheel');
    expect(at, 'the landing stays').toBe(3600);
    // The wheel's own scroll, which reaches the page from where the landing put it.
    await page.evaluate(() => window.scrollBy(0, 200));
    await expect.poll(() => savedY(page, key)).toBe(3800);
    expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(3800);
  });

  test('a key pressed before the landing but reaching the page after it takes the page back', async ({ page }) => {
    const { at } = await lateAfterLanding(page, 'PageDown');
    expect(at).not.toBe(3600);
  });

  test('Try Again on a page that failed to load still lands on the place', async ({ page }) => {
    await openWalkthrough(page);
    await fileInstead(page, await leaveAt(page, 4000), 3600);
    await page.goto('about:blank');
    // Refused once, as a rate limit would (no retries), then answered.
    let refused = false;
    await page.route(WALKTHROUGH_API, async route => {
      if (refused) return route.fallback();
      refused = true;
      await route.fulfill({ status: 429, json: { detail: 'Too many requests' } });
    });
    await page.goBack();
    await page.getByRole('button', { name: 'Try Again' }).click();
    await sectionsShow(page);
    await landsAt(page, 3600);
  });
});

test.describe('touch before the restore', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  const touch = (page: Page, dy: number) => async () => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 500 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 500 - dy }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  test('a touch drag while the page loads cancels the restore', async ({ page }) => {
    expect(await actDuringLoad(page, touch(page, 150))).not.toBe(3600);
  });

  test("a tap whose finger drifts a few pixels leaves the restore to land", async ({ page }) => {
    // Chromium holds back a touch's moves within its own slop; WebKit sends them, so they're sent here.
    const drift = () => page.evaluate(() => {
      const at = (clientY: number) => new Touch({ identifier: 1, target: document.body, clientX: 200, clientY });
      dispatchEvent(new TouchEvent('touchstart', { touches: [at(500)] }));
      dispatchEvent(new TouchEvent('touchmove', { touches: [at(496)] }));
      dispatchEvent(new TouchEvent('touchend', { touches: [] }));
    });
    expect(await actDuringLoad(page, drift)).toBe(3600);
  });
});

test.describe('the guard after a restore', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // Rebuilds the walkthrough with its place filed at 3600, with `then` run in the page the frame
  // after the restore lands there.
  async function afterLanding(page: Page, then: string) {
    await openWalkthrough(page);
    await fileInstead(page, await leaveAt(page, 4000), 3600);
    await page.addInitScript(({ path, then }) => {
      if (location.pathname !== path) return;
      addEventListener('scroll', function landed() {
        if (Math.abs(window.scrollY - 3600) > 1) return;
        removeEventListener('scroll', landed);
        requestAnimationFrame(() => new Function(then)());
      });
    }, { path: WALKTHROUGH, then });
    await rebuild(page);
    await page.waitForTimeout(1500);
    return Math.round(await page.evaluate(() => window.scrollY));
  }

  test("puts the place back after the browser's late move to the top", async ({ page }) => {
    expect(await afterLanding(page, 'window.scrollTo(0, 0)')).toBe(3600);
  });

  test("puts the place back after the browser's own restore to its raw offset", async ({ page }) => {
    await openWalkthrough(page);
    const key = await leaveAt(page, 4000);
    // The place's element 200 px lower, so the landing goes by it and the raw offset differs.
    const { a } = (await savedPlaces(page))[key];
    await page.evaluate(({ key, a }) => {
      const stored = JSON.parse(sessionStorage.getItem('sb_scroll')!);
      stored.entries[key].a = { id: a.id, dy: a.dy + 200 };
      sessionStorage.setItem('sb_scroll', JSON.stringify(stored));
    }, { key, a: a! });
    await page.addInitScript(({ path }) => {
      if (location.pathname !== path) return;
      addEventListener('scroll', function landed() {
        if (Math.abs(window.scrollY - 3800) > 1) return;
        removeEventListener('scroll', landed);
        requestAnimationFrame(() => window.scrollTo(0, 4000));
      });
    }, { path: WALKTHROUGH });
    await rebuild(page);
    await page.waitForTimeout(1500);
    expect(Math.round(await page.evaluate(() => window.scrollY))).toBe(3800);
  });

  test("puts the place back after a late move to the hash's landing", async ({ page }) => {
    await page.goto(`${LEVEL}#parking-tower`);
    await cardsShow(page);
    await settle(page);
    await fileInstead(page, await leaveAt(page, 6000), 6400);
    await page.addInitScript(({ path }) => {
      if (location.pathname !== path) return;
      addEventListener('scroll', function landed() {
        if (Math.abs(window.scrollY - 6400) > 1) return;
        removeEventListener('scroll', landed);
        requestAnimationFrame(() => {
          const el = document.getElementById('parking-tower')!;
          window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(el).scrollMarginTop)));
        });
      });
    }, { path: LEVEL });
    await rebuild(page);
    await page.waitForTimeout(1500);
    expect(Math.round(await page.evaluate(() => window.scrollY))).toBe(6400);
  });

  test('leaves any other move alone', async ({ page }) => {
    expect(await afterLanding(page, 'window.scrollTo(0, 4500)')).toBe(4500);
  });

  test("stops at the reader's first press", async ({ page }) => {
    const reader = "dispatchEvent(new PointerEvent('pointerdown', { button: 0 })); window.scrollTo(0, 0)";
    expect(await afterLanding(page, reader)).toBe(0);
  });

  test("stops at the reader's first key", async ({ page }) => {
    const reader = "dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' })); window.scrollTo(0, 0)";
    expect(await afterLanding(page, reader)).toBe(0);
  });
});

// A signed-in reader's progress can wrap a level or type page's found line and move what is below
// it, so the restore waits for progress: it lands when progress does, at once when it fails, and
// 1.5 s after the content at the latest. Timed in the page: from the first card to the landing.
test.describe("a signed-in reader's restore", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  let ip: string;
  let user: TestUser;

  test.beforeEach(async ({ page, context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    user = makeUser(readFixtures().token, 'restore');
    await apiRegister(page, user, ip);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
  });

  test.afterEach(async ({ page }) => {
    await apiDeleteUser(page, user, ip);
  });

  // Ticks the first two items of Eidos 7, so the found line shows.
  async function tickTwo(page: Page) {
    const login = await page.request.post('/api/auth/login', { data: { email: user.email, password: user.password }, headers: { [TEST_IP_HEADER]: ip } });
    expect(login.status()).toBe(200);
    const { access_token } = (await login.json()) as { access_token: string };
    const levels = (await (await page.request.get('/api/levels/eidos-7')).json()) as { collectibles: { id: number }[] }[];
    for (const { id } of levels.flatMap(l => l.collectibles).slice(0, 2)) {
      const r = await page.request.put(`/api/progress/${id}`, { headers: { Authorization: `Bearer ${access_token}`, [TEST_IP_HEADER]: ip } });
      expect(r.status()).toBe(200);
    }
  }

  // Times the next rebuild in the page: the first card, the found line and the landing at 3300,
  // read by timings() from the first card, the moment the progress wait counts from.
  const timeTheRebuild = (page: Page) => page.addInitScript(() => {
    const w = window as unknown as { cardsAt?: number; foundAt?: number; landedAt?: number };
    new MutationObserver(() => {
      if (w.cardsAt === undefined && document.querySelector('section[id] article[id]')) w.cardsAt = performance.now();
      if (w.foundAt === undefined && [...document.querySelectorAll('main span, main p')].some(el => /found$/.test(el.textContent ?? ''))) {
        w.foundAt = performance.now();
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
    addEventListener('scroll', () => {
      if (w.landedAt === undefined && Math.abs(window.scrollY - 3300) <= 1) w.landedAt = performance.now();
    });
  });

  // Leaves Eidos 7 with its place filed at 3300 and rebuilds it with progress held, timed in the
  // page. Gives the held route once the cards show.
  async function rebuildHeld(page: Page) {
    await tickTwo(page);
    await page.goto(LEVEL);
    await cardsShow(page);
    await expect(page.getByText(/^· (all )?\d+ found$/)).toBeVisible();
    await settle(page);
    await fileInstead(page, await leaveAt(page, 3000), 3300);
    await timeTheRebuild(page);
    await page.goto('about:blank');
    const progress = await holdRoute(page, '**/api/progress');
    await page.goBack();
    await progress.seen;
    await cardsShow(page);
    return progress;
  }
  const timings = (page: Page) => page.evaluate(() => {
    const w = window as unknown as { cardsAt: number; foundAt?: number; landedAt?: number };
    return { landed: w.landedAt === undefined ? null : Math.round(w.landedAt - w.cardsAt), found: w.foundAt === undefined ? null : Math.round(w.foundAt - w.cardsAt) };
  });

  // Where "· N found" takes the count line onto a second line in the container's font (DejaVu Sans,
  // wider than Apple's): a level page and a type page, each under a filter.
  for (const { name, path, width, items, filter } of [
    {
      name: 'Xion under NG+', path: '/levels/xion', width: 320,
      items: async (page: Page) => ((await (await page.request.get('/api/levels/xion')).json()) as { collectibles: { id: number; cycle: string }[] }[])
        .flatMap(l => l.collectibles).filter(c => c.cycle === 'NG+'),
      filter: (page: Page) => page.getByRole('button', { name: 'NG+', exact: true }).click(),
    },
    {
      name: 'Documents under Log Data', path: '/collectibles/documents', width: 360,
      items: async (page: Page) => ((await (await page.request.get('/api/collectibles/documents')).json()) as { locations: { collectibles: { id: number; subtype: string | null }[] }[] }[])
        .flatMap(l => l.locations.flatMap(loc => loc.collectibles)).filter(c => c.subtype === 'Log Data'),
      filter: (page: Page) => page.locator('main select').first().selectOption('Log Data'),
    },
  ]) {
    test(`${name} at ${width} px: the found line that wraps is in before the restore lands`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      const login = await page.request.post('/api/auth/login', { data: { email: user.email, password: user.password }, headers: { [TEST_IP_HEADER]: ip } });
      const { access_token } = (await login.json()) as { access_token: string };
      for (const { id } of (await items(page)).slice(0, 2)) {
        await page.request.put(`/api/progress/${id}`, { headers: { Authorization: `Bearer ${access_token}`, [TEST_IP_HEADER]: ip } });
      }
      await page.goto(path);
      await cardsShow(page);
      await filter(page);
      const found = page.getByText(/^· (all )?\d+ found$/);
      await expect(found).toBeVisible();
      // The precondition: the found text takes the count line onto a second line here.
      const lines = await found.evaluate(el => {
        const line = el.parentElement!;
        const withIt = line.getBoundingClientRect().height;
        (el as HTMLElement).style.display = 'none';
        const without = line.getBoundingClientRect().height;
        (el as HTMLElement).style.display = '';
        return { withIt, without };
      });
      expect(lines.withIt, 'the found text wraps the count line').toBeGreaterThan(lines.without);
      await settle(page);
      const key = await leaveAt(page, 1500);
      const saved = (await savedPlaces(page))[key].a;
      expect(saved, 'an anchor').toBeDefined();
      // 200 px lower than where the page was left, so only the app's restore can put it there.
      const a = { id: saved!.id, dy: saved!.dy + 200 };
      await page.evaluate(({ key, a }) => {
        const stored = JSON.parse(sessionStorage.getItem('sb_scroll')!);
        stored.entries[key].a = a;
        sessionStorage.setItem('sb_scroll', JSON.stringify(stored));
      }, { key, a });
      // No scroll anchoring to hide a landing made before the line wrapped. Set once the document
      // has its root element, which an init script runs before; the data comes later still.
      await page.addInitScript(() => {
        addEventListener('DOMContentLoaded', () => { document.documentElement.style.overflowAnchor = 'none'; });
      });
      await page.goto('about:blank');
      const progress = await holdRoute(page, '**/api/progress');
      await page.goBack();
      await progress.seen;
      await cardsShow(page);
      progress.release();
      await expect(found).toBeVisible();
      const atPlace = () => page.evaluate(({ id, dy }) => {
        const el = document.getElementById(id);
        return el ? Math.abs(el.getBoundingClientRect().top - dy) <= 1 : false;
      }, a);
      await expect.poll(atPlace, { timeout: 10_000 }).toBe(true);
      await page.waitForTimeout(500);
      expect(await atPlace(), 'still there once the line has wrapped').toBe(true);
    });
  }

  test("Back to a #hash entry while progress is still out puts Chromium's landing right at once", async ({ page }) => {
    const progress = await holdRoute(page, '**/api/progress');
    const top = () => page.evaluate(() => {
      const el = document.getElementById('parking-tower');
      return el ? Math.round(el.getBoundingClientRect().top) : null;
    });
    await page.goto(`${LEVEL}#parking-tower`);
    await cardsShow(page);
    // Progress was asked for and is held, so a restore at the Back waits for it.
    await progress.seen;
    await expect.poll(top).toBe(97);
    await settle(page);
    await leaveAt(page, 6000);
    await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('main a')].find(a => a.textContent?.trim().startsWith('Next'))!.click());
    await expect(heading(page, 'Xion')).toBeVisible();
    await page.evaluate(() => {
      const w = window as unknown as { popAt: number; reachedAt?: number };
      addEventListener('popstate', () => { w.popAt = performance.now(); }, { once: true });
      addEventListener('scroll', () => {
        if (w.reachedAt === undefined && Math.abs(window.scrollY - 6000) <= 1) w.reachedAt = performance.now();
      });
    });
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await landsAt(page, 6000);
    // At the first frame, not when the restore, waiting for progress, lands 1.5 s on.
    const { popAt, reachedAt } = await page.evaluate(() => {
      const w = window as unknown as { popAt: number; reachedAt: number };
      return { popAt: w.popAt, reachedAt: w.reachedAt };
    });
    expect(reachedAt - popAt).toBeLessThan(800);
    progress.release();
  });

  // The correction waits for the restore to land before it moves the next Tab's start off the anchor.
  test("after Back to a #hash entry while progress is still out, the next Tab starts at the reader's place once the restore lands", async ({ page }) => {
    const progress = await holdRoute(page, '**/api/progress');
    await page.goto(`${LEVEL}#parking-tower`);
    await cardsShow(page);
    await progress.seen;
    await expect.poll(() => page.evaluate(() => Math.round(document.getElementById('parking-tower')!.getBoundingClientRect().top))).toBe(97);
    await settle(page);
    await leaveAt(page, 6000);
    await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('main a')].find(a => a.textContent?.trim().startsWith('Next'))!.click());
    await expect(heading(page, 'Xion')).toBeVisible();
    await page.goBack();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await landsAt(page, 6000);
    // Past the 1.5 s the restore waits for progress, so it has landed.
    await page.waitForTimeout(2000);
    await tabStartsHere(page);
    progress.release();
  });

  test('progress still held: the restore lands 1.5 s after the content', async ({ page }) => {
    const progress = await rebuildHeld(page);
    await landsAt(page, 3300);
    const { landed } = await timings(page);
    expect(landed).toBeGreaterThanOrEqual(1400);
    expect(landed).toBeLessThan(2600);
    progress.release();
  });

  test('a Contents jump while the restore waits for progress ends the restore', async ({ page }) => {
    const progress = await rebuildHeld(page);
    await page.locator('aside a[href="#parking-tower"]').click();
    const top = () => page.evaluate(() => Math.round(document.getElementById('parking-tower')!.getBoundingClientRect().top));
    await expect.poll(top).toBe(97);
    // Past the 1.5 s the restore would have waited.
    await page.waitForTimeout(2000);
    expect(await top()).toBe(97);
    expect((await timings(page)).landed).toBeNull();
    progress.release();
  });

  test('progress that fails: the restore lands at once', async ({ page }) => {
    await tickTwo(page);
    await page.goto(LEVEL);
    await cardsShow(page);
    await settle(page);
    await fileInstead(page, await leaveAt(page, 3000), 3300);
    await timeTheRebuild(page);
    await page.goto('about:blank');
    await page.route('**/api/progress', route => route.fulfill({ status: 403, json: { detail: 'Not allowed' } }));
    await page.goBack();
    await landsAt(page, 3300);
    // From the first card, not from Back: the page's load time and landsAt's poll ticks aren't the wait.
    expect((await timings(page)).landed, 'well inside the 1.5 s the wait allows').toBeLessThan(1400);
  });

  test('progress on time: the restore lands once it is in', async ({ page }) => {
    const progress = await rebuildHeld(page);
    await page.waitForTimeout(500);
    expect((await timings(page)).landed, 'not before progress').toBeNull();
    progress.release();
    await landsAt(page, 3300);
    const { landed, found } = await timings(page);
    expect(found).not.toBeNull();
    expect(landed!).toBeGreaterThanOrEqual(found!);
  });

  // The restore's landing takes focus off a button or link it carries out of sight, so the reader's
  // next Space can't press what they can't see; a text field keeps it, since typing brings it back.
  test('a button focused while the restore waits gives up focus when the landing carries it out of sight', async ({ page }) => {
    const progress = await rebuildHeld(page);
    const pill = page.getByRole('button', { name: 'NG+', exact: true });
    await pill.focus();
    await expect(pill).toBeFocused();
    expect((await timings(page)).landed, 'before the landing').toBeNull();
    progress.release();
    await landsAt(page, 3300);
    await expect(pill, 'carried out of sight').not.toBeInViewport();
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body), 'focus on the page').toBe(true);
  });

  test('after the landing takes focus off a button it carries out of sight, the next Tab starts at the place', async ({ page }) => {
    const progress = await rebuildHeld(page);
    const pill = page.getByRole('button', { name: 'NG+', exact: true });
    await pill.focus();
    await expect(pill).toBeFocused();
    progress.release();
    await landsAt(page, 3300);
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body), 'focus on the page').toBe(true);
    await tabStartsHere(page);
  });

  test('a text field focused while the restore waits keeps focus when the landing carries it out of sight', async ({ page }) => {
    const progress = await rebuildHeld(page);
    const box = page.getByPlaceholder('Share your thoughts, tips, or questions…');
    await box.focus();
    await expect(box).toBeFocused();
    expect((await timings(page)).landed, 'before the landing').toBeNull();
    progress.release();
    await landsAt(page, 3300);
    await expect(box, 'carried out of sight').not.toBeInViewport();
    await expect(box).toBeFocused();
  });

  // Leaves `path` with its place filed at 3300 and rebuilds it with progress held, so the restore waits
  // with the page up; gives the held route once the cards show.
  async function rebuildHeldAt(page: Page, path: string) {
    await page.goto(path);
    await cardsShow(page);
    await settle(page);
    await fileInstead(page, await leaveAt(page, 3000), 3300);
    await page.goto('about:blank');
    const progress = await holdRoute(page, '**/api/progress');
    await page.goBack();
    await progress.seen;
    await cardsShow(page);
    return progress;
  }

  test('a select focused while the restore waits gives up focus when the landing carries it out of sight', async ({ page }) => {
    // Documents spans one cycle, so its subtype select stands where other types show their pills.
    const progress = await rebuildHeldAt(page, '/collectibles/documents');
    const select = page.locator('main select');
    await select.focus();
    await expect(select).toBeFocused();
    expect(Math.round(await page.evaluate(() => window.scrollY)), 'before the landing').not.toBe(3300);
    progress.release();
    await landsAt(page, 3300);
    await expect(select, 'carried out of sight').not.toBeInViewport();
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body), 'focus on the page').toBe(true);
    // So ArrowDown scrolls the page, rather than changing the filter out of sight.
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(3300);
    await expect(select).toHaveValue('All');
  });

  test("a landing under the open image viewer leaves focus on its toolbar, which the move doesn't carry", async ({ page }) => {
    const progress = await rebuildHeld(page);
    // The viewer opened while the restore waits, with focus on its Close button, drawn over the navbar.
    const thumbnail = page.locator('section[id] article[id] button[type="button"]:has(img)').first();
    await thumbnail.scrollIntoViewIfNeeded();
    await thumbnail.click();
    const viewer = page.locator('.yarl__portal');
    await expect(viewer).toHaveCount(1);
    const close = viewer.getByRole('button', { name: 'Close' });
    await close.focus();
    await expect(close).toBeFocused();
    expect((await timings(page)).landed, 'before the landing').toBeNull();
    progress.release();
    await landsAt(page, 3300);
    await expect(close).toBeFocused();
    // So Escape still closes it.
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
  });
});

// Chromium starts the first Tab after a Back or a reload at the page's top, wherever the place
// is: on Xion at 390 wide it jumped 19,872 px. The first Tab after a return to a saved place starts
// where the reader is instead.
test.describe('the first Tab after a return to a saved place', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  async function openXion(page: Page, y: number) {
    await page.goto('/levels/xion');
    await cardsShow(page);
    await settle(page);
    await leaveAt(page, y);
  }

  // Xion left at `y` by the footer's Privacy link, followed with the DOM's click, which scrolls
  // nothing first, then Back.
  async function backToXion(page: Page, y: number) {
    await openXion(page, y);
    await page.evaluate(() => document.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]')!.click());
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy', exact: true })).toBeVisible();
    await page.goBack();
    await cardsShow(page);
    await landsAt(page, y);
    await settle(page);
  }

  // The second card whose top shows below the navbar.
  const secondCard = (page: Page) => page.evaluate(() => {
    const bar = document.querySelector('nav')!.getBoundingClientRect().bottom;
    return [...document.querySelectorAll('section[id] article[id]')].filter(a => a.getBoundingClientRect().top > bar)[1].id;
  });

  // Whether focus is in the element with the given id, or after it.
  const focusFrom = (page: Page, id: string) => page.evaluate((id) => {
    const el = document.getElementById(id)!;
    const active = document.activeElement!;
    return el.contains(active) || !!(el.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, id);

  test('Back to a place far down starts it there', async ({ page }) => {
    await backToXion(page, 20000);
    await tabStartsHere(page);
  });

  test('a reload starts it there', async ({ page }) => {
    await openXion(page, 20000);
    await page.reload();
    await cardsShow(page);
    await landsAt(page, 20000);
    await settle(page);
    await tabStartsHere(page);
  });

  test('a press first leaves the start where the reader pressed', async ({ page }) => {
    await backToXion(page, 20000);
    // The second card's description brought to the window's foot, so the first card's title still
    // shows above it, then pressed on its first word with nothing scrolled first.
    const id = await secondCard(page);
    const description = page.locator(`[id="${id}"] p`).first();
    await page.evaluate((y) => window.scrollBy(0, y), await description.evaluate(el => Math.ceil(el.getBoundingClientRect().bottom - innerHeight + 8)));
    const target = await description.evaluate((p) => {
      const r = p.getBoundingClientRect();
      const at = { x: r.left + 2, y: r.top + 8 };
      return { ...at, onText: document.elementFromPoint(at.x, at.y) === p };
    });
    expect(target.onText, 'the press lands on the description, not a link in it').toBe(true);
    expect(await page.evaluate((id) => {
      const bar = document.querySelector('nav')!.getBoundingClientRect().bottom;
      const card = document.getElementById(id)!;
      const before = [...document.querySelectorAll('section[id] article[id]')].find(a => a.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING && a.querySelector('h3')!.getBoundingClientRect().top > bar);
      return !!before;
    }, id), "an earlier card's title shows").toBe(true);
    await page.mouse.click(target.x, target.y);
    await page.keyboard.press('Tab');
    expect(await focusFrom(page, id), 'Tab goes on from the press').toBe(true);
  });

  test('focus on a control leaves its Tab order alone', async ({ page }) => {
    await backToXion(page, 20000);
    const id = await secondCard(page);
    const control = page.locator(`[id="${id}"]`).getByRole('button').first();
    await control.focus();
    await page.keyboard.press('Tab');
    expect(await control.evaluate(el => !!(el.compareDocumentPosition(document.activeElement!) & Node.DOCUMENT_POSITION_FOLLOWING)),
      'Tab goes on from the control').toBe(true);
    expect(await focusFrom(page, id)).toBe(true);
  });

  test('with the top of the page showing, the first Tab reaches the navbar first, as on a fresh load', async ({ page }) => {
    await backToXion(page, 40);
    await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('nav')), 'Tab lands in the navbar').toBe(true);
  });
});
