import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { sectionsShow } from '../helpers/scroll';

// A walkthrough's Previous and Next come from its category's list, a second request. Its failure
// is a toast only once the walkthrough shows: an unknown category's list could 404 before the
// walkthrough did, and the toast stayed over the 404 page. Until the list is in, the footer holds
// the Next card's row with a skeleton: it read "Finished · All Walkthroughs", as on a category's
// last page, while the list loaded or waited offline.

const TOAST = "Couldn't load previous/next walkthroughs.";
const NOT_FOUND_TITLE = '404 Page Not Found | Stellar Blade Guide';
// First in the main story: Next and no Previous.
const FIRST = '/walkthroughs/main-story/7th-airborne-squad';
const LIST_PATH = '/api/walkthroughs/main-story';

const footer = (page: Page) => page.locator('main div.border-t:has(+ section)');
const footerLink = (page: Page, label: 'Next' | 'Previous' | 'Finished') =>
  page.getByRole('link', { name: new RegExp(`^${label}`) });

// What the page ever shows, from document start: the toast, and the footer's Finished card.
async function watch(page: Page): Promise<void> {
  await page.addInitScript(toast => {
    const seen = new Set<string>();
    (window as unknown as { __seen: Set<string> }).__seen = seen;
    new MutationObserver(() => {
      if (document.body?.textContent?.includes(toast)) seen.add('toast');
      const all = document.querySelector('main a[href="/walkthroughs"]');
      if (all?.textContent?.startsWith('Finished')) seen.add('Finished');
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, TOAST);
}
const seen = (page: Page) => page.evaluate(() => [...(window as unknown as { __seen: Set<string> }).__seen]);

// Marks when the page has read the body of an answer from `path`, as apiError reads a refusal's.
async function noteBodyRead(page: Page, path: string): Promise<void> {
  await page.addInitScript(p => {
    const json = Response.prototype.json;
    Response.prototype.json = function (this: Response) {
      const read = json.call(this);
      if (new URL(this.url).pathname === p) {
        const mark = () => { (window as unknown as { __read: boolean }).__read = true; };
        void read.then(mark, mark);
      }
      return read;
    };
  }, path);
}

// Lets what a change set off run: React's effects and TanStack's notify.
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise(resolve => {
    const ch = new MessageChannel();
    let turns = 0;
    ch.port1.onmessage = () => (++turns === 2 ? resolve(null) : ch.port2.postMessage(null));
    ch.port2.postMessage(null);
  }));
}

// Once the list's refusal is read, TanStack hands it on in a zero-delay timer, and React renders it
// and runs the page's effects.
async function listHandled(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as unknown as { __read?: boolean }).__read === true);
  await page.evaluate(() => new Promise(resolve => setTimeout(() => setTimeout(resolve, 0), 0)));
  await settle(page);
}

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test.describe('the toast for a list that failed', () => {
  test('an unknown category whose list 404s first shows the 404 page with no toast', async ({ page }) => {
    await watch(page);
    await noteBodyRead(page, '/api/walkthroughs/no-such-category');
    const walkthrough = await holdRoute(page, '**/api/walkthroughs/no-such-category/no-such-walkthrough');
    const list = page.waitForResponse(r => new URL(r.url()).pathname === '/api/walkthroughs/no-such-category');
    await page.goto('/walkthroughs/no-such-category/no-such-walkthrough');
    expect((await list).status(), 'the real API refuses the list').toBe(404);
    await walkthrough.seen;
    await listHandled(page);

    walkthrough.release();
    await expect(page.getByRole('heading', { level: 1, name: 'Page Not Found', exact: true })).toBeVisible();
    await expect(page).toHaveTitle(NOT_FOUND_TITLE);
    await settle(page);
    expect(await seen(page), 'no toast, ever').toEqual([]);
  });

  test('a walkthrough whose list fails before it lands gets the toast once it shows', async ({ page }) => {
    await watch(page);
    await noteBodyRead(page, LIST_PATH);
    await page.route(`**${LIST_PATH}`, route => route.fulfill({ status: 404, json: { detail: 'No walkthroughs found for this type' } }));
    const walkthrough = await holdRoute(page, `**/api${FIRST}`);
    await page.goto(FIRST);
    await walkthrough.seen;
    await listHandled(page);
    expect(await seen(page), 'nothing while the walkthrough loads').toEqual([]);

    walkthrough.release();
    await sectionsShow(page);
    await expect(page.getByRole('status').getByText(TOAST, { exact: true })).toBeVisible();
  });
});

test.describe('the footer before the list is in', () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    test(`at ${viewport.width} wide, it holds the Next card's row with a skeleton while the list loads`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await watch(page);
      const list = await holdRoute(page, `**${LIST_PATH}`);
      await page.goto(FIRST);
      await sectionsShow(page);
      await list.seen;
      await settle(page);
      await expect(footer(page).locator('[aria-hidden="true"] .animate-pulse').first()).toBeVisible();
      await expect(footer(page).getByRole('link')).toHaveCount(0);
      const held = (await footer(page).boundingBox())!.height;

      list.release();
      await expect(footerLink(page, 'Next')).toBeVisible();
      await expect(footer(page).locator('.animate-pulse')).toHaveCount(0);
      expect((await footer(page).boundingBox())!.height, 'the row keeps its height').toBe(held);
      expect(await seen(page), 'never Finished').toEqual([]);
    });
  }

  test('a list held offline shows the skeleton, then fills in by itself', async ({ page, context }) => {
    await watch(page);
    // Retried as a network failure is, after a 1 s wait; the clock runs past it.
    await page.clock.install();
    const list = { pass: false, asked: 0 };
    await page.route(`**${LIST_PATH}`, route => {
      list.asked += 1;
      return list.pass ? route.fallback() : route.abort('failed');
    });
    const failed = page.waitForEvent('requestfailed', r => new URL(r.url()).pathname === LIST_PATH);
    await page.goto(FIRST);
    await failed;
    await sectionsShow(page);

    await context.setOffline(true);
    // Past the first retry's wait, which finds the browser offline and holds the retry.
    for (let second = 0; second < 3; second++) {
      await settle(page);
      await page.clock.runFor(1000);
    }
    await settle(page);
    await expect(footer(page).locator('[aria-hidden="true"] .animate-pulse').first()).toBeVisible();
    await expect(footer(page).getByRole('link')).toHaveCount(0);
    expect(list.asked, 'the retry held, not sent').toBe(1);

    list.pass = true;
    await context.setOffline(false);
    await expect(footerLink(page, 'Next')).toBeVisible();
    expect(list.asked).toBe(2);
    expect(await seen(page), 'never Finished, and no toast').toEqual([]);
  });
});
