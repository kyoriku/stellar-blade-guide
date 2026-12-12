import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { NETWORK_ERROR_MESSAGE } from '../../client/src/constants/errorCopy';

// A fetch with no data that TanStack holds (fetchStatus 'paused': offline until the browser's
// 'online' event, or a retry while the tab is hidden) leaves isLoading false, so a page, a thread
// or a search has to wait with its skeleton, never a 404 or an empty answer, and fill in, in the
// same document, once the fetch goes. context.setOffline fires 'offline' and 'online' in Chromium,
// as a dropped connection does.

const NOT_FOUND_TITLE = '404 Page Not Found | Stellar Blade Guide';
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const cards = (page: Page) => page.locator('section[id] article[id]');
const tryAgain = (page: Page) => page.getByRole('button', { name: 'Try Again' });

// A reload clears window properties; TanStack's resume keeps them.
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { __kept: boolean }).__kept = true; });
const sameDocument = (page: Page) => page.evaluate(() => '__kept' in window);

// Lets what a change set off run: React's effects and TanStack's notify.
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise(resolve => {
    const ch = new MessageChannel();
    let turns = 0;
    ch.port1.onmessage = () => (++turns === 2 ? resolve(null) : ch.port2.postMessage(null));
    ch.port2.postMessage(null);
  }));
}

// Each of these phrases the page ever shows, from document start, its title and screen-reader
// text included: a false answer painted even once fails the test.
async function watchFor(page: Page, phrases: string[]): Promise<void> {
  await page.addInitScript(list => {
    const seen = new Set<string>();
    (window as unknown as { __shown: Set<string> }).__shown = seen;
    new MutationObserver(() => {
      const text = `${document.title}\n${document.body?.textContent ?? ''}`;
      for (const phrase of list) if (text.includes(phrase)) seen.add(phrase);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, phrases);
}
const shown = (page: Page) => page.evaluate(() => [...(window as unknown as { __shown: Set<string> }).__shown]);

// The requests for one API path, and the page loads, from here on.
function countRequests(page: Page, apiPath: string) {
  const seen = { api: 0, documents: 0 };
  page.on('request', r => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) seen.documents += 1;
    else if (new URL(r.url()).pathname === `/api${apiPath}`) seen.api += 1;
  });
  return seen;
}

// The page's own link, by the DOM's click: Playwright's click hovers first, and the hover would
// warm the page while still online.
const follow = (page: Page, href: string) =>
  page.locator(`main a[href="${href}"]`).first().evaluate(a => (a as HTMLAnchorElement).click());

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test.describe('a page with no data yet, opened offline', () => {
  const PAGES = [
    { what: 'a level page', from: '/levels', to: '/levels/eidos-7', title: 'Eidos 7' },
    { what: 'a type page', from: '/collectibles', to: '/collectibles/documents', title: 'Documents' },
    { what: 'a walkthrough category', from: '/walkthroughs', to: '/walkthroughs/side-quests', title: 'Side Quests' },
    // Its skeleton has no h1 after a link: the server's title is the list page's.
    { what: 'a walkthrough', from: '/walkthroughs/side-quests', to: null, title: null },
  ] as const;

  for (const p of PAGES) {
    test(`${p.what} waits with its skeleton, then loads by itself`, async ({ page, context }) => {
      await watchFor(page, ['Page Not Found']);
      await page.goto(p.from);
      const firstWalkthrough = page.locator('main a[href^="/walkthroughs/side-quests/"]').first();
      const to = p.to ?? (await firstWalkthrough.getAttribute('href'))!;
      const seen = countRequests(page, to);
      await mark(page);

      await context.setOffline(true);
      await follow(page, to);
      if (p.title) {
        await expect(heading(page, p.title)).toBeVisible();
      } else {
        await expect(heading(page, 'Side Quests')).toHaveCount(0);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
      }
      await expect(page.locator('main .animate-pulse').first()).toBeVisible();
      await settle(page);
      await expect(page).not.toHaveTitle(NOT_FOUND_TITLE);
      expect(seen.api, 'held until the connection is back, never sent').toBe(0);

      await context.setOffline(false);
      const loaded = p.to === '/walkthroughs/side-quests' ? firstWalkthrough
        : p.to ? cards(page).first()
        : page.locator('.walkthrough-content').first();
      await expect(loaded).toBeVisible();
      expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
      expect(await sameDocument(page)).toBe(true);
      expect(await shown(page), 'never the 404 page').toEqual([]);
    });
  }

  test('a level link pressed offline as a reader presses it, hover first, waits with its skeleton, then loads by itself', async ({ page, context }) => {
    await watchFor(page, ['Page Not Found']);
    await page.goto('/levels');
    const seen = countRequests(page, '/levels/eidos-7');
    await mark(page);

    await context.setOffline(true);
    // Playwright's click hovers first, as a reader's does: the page waits with its skeleton, then
    // loads in one request, shared with whatever the hover asked for.
    await page.locator('main a[href="/levels/eidos-7"]').first().click();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await expect(page.locator('#skeleton-1')).toBeVisible();
    await settle(page);
    expect(seen.api, 'held, not sent').toBe(0);

    await context.setOffline(false);
    await expect(cards(page).first()).toBeVisible();
    expect(seen, 'the hover and the page share one request, in the same document').toEqual({ api: 1, documents: 0 });
    expect(await sameDocument(page)).toBe(true);
    expect(await shown(page), 'never the 404 page').toEqual([]);
  });
});

test.describe('a fetch held another way', () => {
  test('Try Again pressed offline waits with the skeleton, then loads by itself', async ({ page, context }) => {
    await watchFor(page, ['Page Not Found']);
    // Retried as a network failure is (main.tsx), 1, 2 and 4 seconds apart (TanStack's default delays); the clock jumps the waits.
    await page.clock.install();
    const level = { pass: false, asked: 0 };
    await page.route('**/api/levels/eidos-7', route => {
      level.asked += 1;
      return level.pass ? route.fallback() : route.abort('failed');
    });
    await page.goto('/levels/eidos-7');
    await expect.poll(async () => {
      await page.clock.fastForward(1000);
      return heading(page, 'Connection problem').count();
    }, { intervals: [100], timeout: 15_000 }).toBe(1);
    await expect(page.getByText(NETWORK_ERROR_MESSAGE, { exact: true })).toBeVisible();
    const seen = countRequests(page, '/levels/eidos-7');
    await mark(page);

    await context.setOffline(true);
    await tryAgain(page).click();
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await expect(page.locator('#skeleton-1')).toBeVisible();
    await settle(page);
    expect(level.asked, 'held, not sent').toBe(4);

    level.pass = true;
    await context.setOffline(false);
    await expect(cards(page).first()).toBeVisible();
    expect(level.asked).toBe(5);
    expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
    expect(await sameDocument(page)).toBe(true);
    expect(await shown(page), 'never the 404 page').toEqual([]);
  });

  test('a connection lost during a retry waits with the skeleton, then loads by itself', async ({ page, context }) => {
    await watchFor(page, ['Page Not Found']);
    await page.clock.install();
    const level = { pass: false, asked: 0 };
    await page.route('**/api/levels/eidos-7', route => {
      level.asked += 1;
      return level.pass ? route.fallback() : route.abort('failed');
    });
    const failed = page.waitForEvent('requestfailed', r => new URL(r.url()).pathname === '/api/levels/eidos-7');
    await page.goto('/levels/eidos-7');
    await failed;
    await settle(page);
    await expect(page.locator('#skeleton-1')).toBeVisible();
    const seen = countRequests(page, '/levels/eidos-7');
    await mark(page);

    await context.setOffline(true);
    // Past the first retry's 1 s wait, which finds the browser offline and holds the retry.
    for (let second = 0; second < 3; second++) {
      await settle(page);
      await page.clock.runFor(1000);
    }
    await settle(page);
    await expect(page.locator('#skeleton-1')).toBeVisible();
    expect(level.asked, 'the retry held, not sent').toBe(1);

    level.pass = true;
    await context.setOffline(false);
    await expect(cards(page).first()).toBeVisible();
    expect(level.asked).toBe(2);
    expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
    expect(await sameDocument(page)).toBe(true);
    expect(await shown(page), 'never the 404 page').toEqual([]);
  });

  test('a retry held while the tab is hidden waits with the skeleton, then loads once the tab shows', async ({ page }) => {
    await watchFor(page, ['Page Not Found']);
    // The tab reads as hidden until the test shows it: TanStack holds a retry in a hidden tab.
    await page.addInitScript(() => {
      const w = window as unknown as { __hidden: boolean };
      w.__hidden = true;
      Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (w.__hidden ? 'hidden' : 'visible') });
      Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => w.__hidden });
    });
    await page.clock.install();
    const level = { asked: 0 };
    await page.route('**/api/levels/eidos-7', route => (++level.asked === 1
      ? route.fulfill({ status: 500, json: { detail: 'E2E server error' } })
      : route.fallback()));
    const failed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/levels/eidos-7');
    await page.goto('/levels/eidos-7');
    await (await failed).finished();
    const seen = countRequests(page, '/levels/eidos-7');
    await mark(page);

    // Past the 1 s retry wait, and the 2 s and 4 s waits that would follow had the retry gone.
    for (let second = 0; second < 8; second++) {
      await settle(page);
      await page.clock.runFor(1000);
    }
    await settle(page);
    await expect(heading(page, 'Eidos 7')).toBeVisible();
    await expect(page.locator('#skeleton-1')).toBeVisible();
    expect(level.asked, 'the retry held, not sent').toBe(1);

    await page.evaluate(() => {
      (window as unknown as { __hidden: boolean }).__hidden = false;
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await expect(cards(page).first()).toBeVisible();
    expect(level.asked).toBe(2);
    expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
    expect(await sameDocument(page)).toBe(true);
    expect(await shown(page), 'never the 404 page').toEqual([]);
  });
});

test.describe('what stays as it was', () => {
  test('a page cached earlier and gone stale opens offline with its content, not the skeleton', async ({ page, context }) => {
    await page.clock.install();
    await page.goto('/levels/eidos-7');
    await expect(cards(page).first()).toBeVisible();
    await mark(page);
    await page.locator('nav a[href="/"]').first().evaluate(a => (a as HTMLAnchorElement).click());
    await expect(cards(page)).toHaveCount(0);
    // Stale (staleTime 30 minutes) but kept (gcTime an hour): the visit refetches, which offline waits.
    await page.clock.fastForward('31:00');
    const seen = countRequests(page, '/levels/eidos-7');

    await context.setOffline(true);
    await follow(page, '/levels/eidos-7');
    await expect(cards(page).first()).toBeVisible();
    await expect(page.locator('#skeleton-1')).toHaveCount(0);
    expect(seen.api).toBe(0);

    await context.setOffline(false);
    await expect.poll(() => seen.api, { message: 'the refetch goes once the connection is back' }).toBe(1);
    await expect(cards(page).first()).toBeVisible();
    expect(seen.documents).toBe(0);
    expect(await sameDocument(page)).toBe(true);
  });

  test('an address no page has is still the 404 page online', async ({ page }) => {
    for (const path of ['/levels/not-a-level', '/collectibles/not-a-type', '/walkthroughs/not-a-category']) {
      let asked = 0;
      const count = (r: { url(): string }) => { if (new URL(r.url()).pathname.startsWith('/api/')) asked += 1; };
      page.on('request', count);
      await page.goto(path);
      await expect(heading(page, 'Page Not Found')).toBeVisible();
      await expect(page).toHaveTitle(NOT_FOUND_TITLE);
      await expect(tryAgain(page)).toHaveCount(0);
      page.off('request', count);
      expect(asked, `${path}: its guard answers, asking the API nothing`).toBe(0);
    }

    // The API's own 404, which isn't retried.
    const missing = '/walkthroughs/main-story/no-such-walkthrough';
    const seen = countRequests(page, missing);
    await page.goto(missing);
    await expect(heading(page, 'Page Not Found')).toBeVisible();
    await expect(page).toHaveTitle(NOT_FOUND_TITLE);
    await expect(tryAgain(page)).toHaveCount(0);
    expect(seen.api, `${missing}: asked once`).toBe(1);
  });
});

test.describe('a thread whose comments aren\'t cached, on a page that is, offline', () => {
  const BODY = 'E2E offline comment';

  test("waits with its skeleton, not 'No comments yet', then loads by itself", async ({ page, context }) => {
    await watchFor(page, ['No comments yet. Be the first!']);
    const created = new Date().toISOString();
    const thread = { asked: 0 };
    await page.route('**/api/comments/level/*', route => {
      thread.asked += 1;
      return route.fulfill({
        json: [{
          id: 990001, content_type: 'level', content_id: 1, parent_id: null, body: BODY, is_deleted: false,
          created_at: created, updated_at: created, user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [],
        }],
      });
    });
    await page.goto('/levels');
    // A hover warms the level's data, never its thread (usePrefetch).
    const warmed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/levels/eidos-7');
    await page.locator('main a[href="/levels/eidos-7"]').first().hover();
    await (await warmed).finished();
    await settle(page);
    await page.mouse.move(5, 700);
    const seen = countRequests(page, '/levels/eidos-7');
    await mark(page);

    await context.setOffline(true);
    await follow(page, '/levels/eidos-7');
    await expect(cards(page).first()).toBeVisible();
    const comments = page.locator('section').filter({ has: page.locator('[data-comments-heading]') });
    await expect(comments.locator('.animate-pulse')).toHaveCount(3);
    await settle(page);
    expect(thread.asked, 'held, not sent').toBe(0);

    await context.setOffline(false);
    await expect(comments.getByText(BODY, { exact: true })).toBeVisible();
    expect(thread.asked, 'one request for the thread').toBe(1);
    expect(seen, 'the level page asked nothing more, in the same document').toEqual({ api: 0, documents: 0 });
    expect(await sameDocument(page)).toBe(true);
    expect(await shown(page), 'never an empty thread').toEqual([]);
  });
});

test.describe('the search, offline', () => {
  const RESULT = { kind: 'level', id: 1, title: 'Eidos 7 (offline)', snippet: null, navigation_url: '/levels/eidos-7', score: 4 };
  const NO_RESULTS = 'No results for “nano”';
  const stubSearch = (page: Page) =>
    page.route('**/api/search/**', route => route.fulfill({ json: { query: 'nano', total: 1, results: [RESULT] } }));

  // The 300 ms debounce, then the 600 ms a list stays put before it's read out.
  async function letItSettle(page: Page) {
    await settle(page);
    await page.clock.runFor(400);
    await settle(page);
    await page.clock.runFor(700);
    await settle(page);
  }

  test.describe('in the bar', () => {
    test.use({ viewport: { width: 1280, height: 800 } });
    const panel = (page: Page) => page.locator('.animate-drop-in');
    const status = (page: Page) => panel(page).locator('xpath=following-sibling::p[@aria-live="polite" and @aria-atomic="true"]');

    test("shows its skeleton and says nothing, never 'No results', then lists them once back online", async ({ page, context }) => {
      await watchFor(page, [NO_RESULTS]);
      await page.clock.install();
      await stubSearch(page);
      await page.goto('/privacy');
      const seen = countRequests(page, '/search/');
      await mark(page);

      await context.setOffline(true);
      await page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true }).click();
      await page.getByPlaceholder('Search…').fill('nano');
      await letItSettle(page);
      await expect(panel(page).locator('.animate-pulse')).toHaveCount(6);
      await expect(status(page)).toHaveText('');
      expect(seen.api, 'held, not sent').toBe(0);

      await context.setOffline(false);
      await expect(panel(page).getByText(RESULT.title, { exact: true })).toBeVisible();
      await expect(status(page)).toHaveText(`1 result found. Enter opens ${RESULT.title}.`);
      expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
      expect(await sameDocument(page)).toBe(true);
      expect(await shown(page), "never 'No results'").toEqual([]);
    });
  });

  test.describe('in the phone menu', () => {
    test.use({ viewport: { width: 390, height: 844 } });
    const drawer = (page: Page) => page.locator('#mobile-menu');
    const status = (page: Page) => drawer(page).locator('p[aria-live="polite"][aria-atomic="true"]');

    test("says 'Searching…' over its skeleton, never 'No results', then lists them once back online", async ({ page, context }) => {
      await watchFor(page, [NO_RESULTS]);
      await page.clock.install();
      await stubSearch(page);
      await page.goto('/privacy');
      const seen = countRequests(page, '/search/');
      await mark(page);

      await context.setOffline(true);
      await page.getByRole('button', { name: 'Toggle menu', exact: true }).click();
      await drawer(page).locator('input[name="text"]').fill('nano');
      await letItSettle(page);
      await expect(drawer(page).getByText('Searching…', { exact: true })).toBeVisible();
      await expect(drawer(page).locator('.animate-pulse')).toHaveCount(6);
      await expect(status(page)).toHaveText('');
      expect(seen.api, 'held, not sent').toBe(0);

      await context.setOffline(false);
      await expect(drawer(page).getByText('1 result found', { exact: true })).toBeVisible();
      await expect(status(page)).toHaveText(`1 result found. The first is ${RESULT.title}.`);
      expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
      expect(await sameDocument(page)).toBe(true);
      expect(await shown(page), "never 'No results'").toEqual([]);
    });
  });
});
