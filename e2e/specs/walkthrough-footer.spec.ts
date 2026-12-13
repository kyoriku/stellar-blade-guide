import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { sectionsShow } from '../helpers/scroll';

// A walkthrough's Previous and Next come from its category's list, a second request. Its failure
// is a toast only once the walkthrough shows: an unknown category's list could 404 before the
// walkthrough did, and the toast stayed over the 404 page.

const TOAST = "Couldn't load previous/next walkthroughs.";
const NOT_FOUND_TITLE = '404 Page Not Found | Stellar Blade Guide';
const FIRST = '/walkthroughs/main-story/7th-airborne-squad';
const LIST_PATH = '/api/walkthroughs/main-story';

// Whether the page ever shows the toast, from document start.
async function watch(page: Page): Promise<void> {
  await page.addInitScript(toast => {
    const seen = new Set<string>();
    (window as unknown as { __seen: Set<string> }).__seen = seen;
    new MutationObserver(() => {
      if (document.body?.textContent?.includes(toast)) seen.add('toast');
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
