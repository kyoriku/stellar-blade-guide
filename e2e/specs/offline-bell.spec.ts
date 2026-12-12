import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { readFixtures, type Fixtures } from '../helpers/db';
import { holdRoute } from '../helpers/route';
import { NOTIFICATIONS_ERROR_MESSAGE } from '../../client/src/constants/errorCopy';

// The bell's list (hooks/useNotifications.ts) with no data yet, before the session's token lands,
// loading, or held by TanStack (fetchStatus 'paused': offline until the browser's 'online' event,
// or a retry while the tab is hidden), leaves its panel waiting with a skeleton, never "No
// notifications yet.", and lists it in the same document once the fetch goes. A list that failed
// says so. A loaded list whose refetch is held stays as it is. The list is asked for only with a
// token, so every test signs in; context.setOffline fires 'offline' and 'online' in Chromium, as a
// dropped connection does.

const EMPTY = 'No notifications yet.';
const LABEL = 'E2E held notification';
// Every answer to the list: one unread reply, so no test needs rows in the database.
const LIST = {
  items: [{
    id: 990002, type: 'comment_reply', actor_username: 'e2e_someone', label: LABEL, url: '/privacy',
    content_type: 'walkthrough', content_id: 1, is_read: false, created_at: new Date().toISOString(),
  }],
  unread_count: 1,
};

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ });
const panelOf = async (page: Page) => page.locator(`[id="${await bell(page).getAttribute('aria-controls')}"]`);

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

// After a link: RootLayout's effect asks again, then TanStack's notify runs (a zero-delay timer,
// queued before this one), then React renders what it set. Nothing on screen marks the hold.
async function afterLink(page: Page): Promise<void> {
  await settle(page);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await settle(page);
}

// The requests for the list, and the page loads, from here on.
function countRequests(page: Page) {
  const seen = { api: 0, documents: 0 };
  page.on('request', r => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) seen.documents += 1;
    else if (new URL(r.url()).pathname === '/api/notifications') seen.api += 1;
  });
  return seen;
}

// From document start, whether the open panel ever says it has nothing, and, once armed, whether
// it ever shows the skeleton. Only while open: the shut panel waits unseen.
const watchOpenPanel = (page: Page) => page.addInitScript(phrase => {
  const w = window as unknown as { __emptyShown: boolean; __skeletonArmed: boolean; __skeletonShown: boolean };
  w.__emptyShown = false;
  w.__skeletonArmed = false;
  w.__skeletonShown = false;
  new MutationObserver(() => {
    const open = document.querySelector('button[aria-label^="Notifications"][aria-expanded="true"]');
    const id = open?.getAttribute('aria-controls');
    const panel = id ? document.getElementById(id) : null;
    if (!panel) return;
    if (panel.textContent?.includes(phrase)) w.__emptyShown = true;
    if (w.__skeletonArmed && panel.querySelector('.animate-pulse')) w.__skeletonShown = true;
  }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-expanded'] });
}, EMPTY);
const emptyShown = (page: Page) => page.evaluate(() => (window as unknown as { __emptyShown: boolean }).__emptyShown);
const armSkeletonWatch = (page: Page) => page.evaluate(() => { (window as unknown as { __skeletonArmed: boolean }).__skeletonArmed = true; });
const skeletonShown = (page: Page) => page.evaluate(() => (window as unknown as { __skeletonShown: boolean }).__skeletonShown);

// A panel on a list not yet in: the skeleton's three rows, never the empty line or the error,
// and no unread count.
async function expectWaiting(page: Page, panel: Locator) {
  await expect(panel.locator('.animate-pulse')).toHaveCount(3);
  await expect(panel.getByText(EMPTY, { exact: true })).toHaveCount(0);
  await expect(panel.getByText(NOTIFICATIONS_ERROR_MESSAGE, { exact: true })).toHaveCount(0);
  await expect(bell(page)).toHaveAccessibleName('Notifications');
}

async function openPanel(page: Page) {
  await bell(page).click();
  await expect(bell(page)).toHaveAttribute('aria-expanded', 'true');
  return panelOf(page);
}

async function openWaiting(page: Page) {
  const panel = await openPanel(page);
  await expectWaiting(page, panel);
  return panel;
}

test.describe('the bell, signed in, with its list not yet in', () => {
  // The bell shows from lg.
  test.use({ viewport: { width: 1280, height: 800 } });
  let fx: Fixtures;
  let ip: string;
  let user: TestUser;
  let seq = 0;

  test.beforeAll(() => {
    fx = readFixtures();
  });

  test.beforeEach(async ({ page, context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    user = makeUser(fx.token, `bellheld${++seq}`);
    await apiRegister(page, user, ip);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    await watchOpenPanel(page);
  });

  test.afterEach(async ({ page, context }) => {
    await context.setOffline(false);
    await apiDeleteUser(page, user, ip);
  });

  test("before the session's token lands, a returning reader's panel shows the skeleton, never the empty line, then lists it", async ({ page }) => {
    await page.route('**/api/notifications', route => (
      route.request().method() === 'GET' ? route.fulfill({ json: LIST }) : route.fallback()));
    // The first visit stores the display identity, so the next load shows the bell at once, while
    // its refresh is out and the list isn't asked for yet.
    await page.goto('/privacy');
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)');
    const refresh = await holdRoute(page, '**/api/auth/refresh');
    await page.reload();
    await refresh.seen;

    const panel = await openWaiting(page);
    refresh.release();
    await expect(panel.getByRole('link')).toContainText(LABEL);
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)');
    await expect(panel.locator('.animate-pulse')).toHaveCount(0);
    expect(await emptyShown(page), 'the open panel never said it had nothing').toBe(false);
  });

  test('while its first fetch is out, the panel shows the skeleton, never the empty line, then lists it', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let arrived!: () => void;
    const seen = new Promise<void>(resolve => { arrived = resolve; });
    await page.route('**/api/notifications', async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      arrived();
      await gate;
      return route.fulfill({ json: LIST });
    });
    await page.goto('/privacy');
    await seen;

    const panel = await openWaiting(page);
    release();
    await expect(panel.getByRole('link')).toContainText(LABEL);
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)');
    await expect(panel.locator('.animate-pulse')).toHaveCount(0);
    expect(await emptyShown(page), 'the open panel never said it had nothing').toBe(false);
  });

  test('a connection lost during its first fetch shows the skeleton, never the empty line, then lists it by itself', async ({ page, context }) => {
    // Retried as a network failure is (main.tsx), after 1 s; the clock jumps the wait.
    await page.clock.install();
    let asked = 0;
    await page.route('**/api/notifications', async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (++asked === 1) {
        await context.setOffline(true);
        return route.abort();
      }
      return route.fulfill({ json: LIST });
    });
    const failed = page.waitForEvent('requestfailed', r => new URL(r.url()).pathname === '/api/notifications');
    await page.goto('/privacy');
    await failed;
    await settle(page);
    const seen = countRequests(page);
    await mark(page);
    // Past the retry's 1 s wait, which finds the browser offline and holds the retry.
    await page.clock.runFor(1000);
    await settle(page);

    const panel = await openWaiting(page);
    expect(asked, 'the retry held, not sent').toBe(1);

    await context.setOffline(false);
    await expect(panel.getByRole('link')).toContainText(LABEL);
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)');
    await expect(panel.locator('.animate-pulse')).toHaveCount(0);
    expect(asked).toBe(2);
    expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });

    // Loaded, a refetch the connection holds keeps the list: RootLayout asks again on a link once
    // the list is 30 s old.
    await armSkeletonWatch(page);
    await page.clock.runFor(31_000);
    await context.setOffline(true);
    await page.locator('footer a[href="/terms"]').evaluate(a => (a as HTMLAnchorElement).click());
    await expect(heading(page, 'Terms of Service')).toBeVisible();
    await afterLink(page);
    await expect(panel.getByRole('link')).toContainText(LABEL);
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)');
    expect(asked, 'held, not sent').toBe(2);
    await context.setOffline(false);
    await expect.poll(() => asked, { message: 'the refetch goes once the connection is back' }).toBe(3);
    await expect(panel.getByRole('link')).toContainText(LABEL);
    expect(seen.documents).toBe(0);
    expect(await sameDocument(page)).toBe(true);
    expect(await skeletonShown(page), 'the held refetch never hid the list').toBe(false);
    expect(await emptyShown(page), 'the open panel never said it had nothing').toBe(false);
  });

  test('a retry held while the tab is hidden shows the skeleton, then lists it once the tab shows', async ({ page }) => {
    // The tab reads as hidden until the test shows it: TanStack holds a retry in a hidden tab.
    await page.addInitScript(() => {
      const w = window as unknown as { __hidden: boolean };
      w.__hidden = true;
      Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (w.__hidden ? 'hidden' : 'visible') });
      Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => w.__hidden });
    });
    await page.clock.install();
    let asked = 0;
    await page.route('**/api/notifications', route => {
      if (route.request().method() !== 'GET') return route.fallback();
      return ++asked === 1
        ? route.fulfill({ status: 500, json: { detail: 'E2E server error' } })
        : route.fulfill({ json: LIST });
    });
    const failed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/notifications');
    await page.goto('/privacy');
    await (await failed).finished();
    const seen = countRequests(page);
    await mark(page);
    // Past the 1 s retry wait, and the 2 s and 4 s waits that would follow had the retry gone.
    for (let second = 0; second < 8; second++) {
      await settle(page);
      await page.clock.runFor(1000);
    }
    await settle(page);

    const panel = await openWaiting(page);
    expect(asked, 'the retry held, not sent').toBe(1);

    // AuthContext's own handler sends nothing here: the token is held, and fresh.
    await page.evaluate(() => {
      (window as unknown as { __hidden: boolean }).__hidden = false;
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await expect(panel.getByRole('link')).toContainText(LABEL);
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)');
    expect(asked).toBe(2);
    expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
    expect(await sameDocument(page)).toBe(true);
    expect(await emptyShown(page), 'the open panel never said it had nothing').toBe(false);
  });

  test('a list that failed says so, and asked for again offline by a link shows the skeleton, then lists it by itself', async ({ page, context }) => {
    await page.clock.install();
    let asked = 0;
    await page.route('**/api/notifications', route => {
      if (route.request().method() !== 'GET') return route.fallback();
      return ++asked <= 4 ? route.abort('failed') : route.fulfill({ json: LIST });
    });
    let failures = 0;
    page.on('requestfailed', r => { if (new URL(r.url()).pathname === '/api/notifications') failures += 1; });
    await page.goto('/privacy');
    // Its four tries fail, 1, 2 and 4 seconds apart (main.tsx retries a network failure 3 times),
    // with no 'offline' event, as on Wi-Fi with no internet.
    await expect.poll(async () => {
      await page.clock.fastForward(1000);
      return failures;
    }, { intervals: [100], timeout: 15_000 }).toBe(4);
    await settle(page);
    const seen = countRequests(page);
    await mark(page);

    const panel = await openPanel(page);
    await expect(panel.getByText(NOTIFICATIONS_ERROR_MESSAGE, { exact: true })).toBeVisible();
    await expect(panel.locator('.animate-pulse')).toHaveCount(0);
    await expect(panel.getByText(EMPTY, { exact: true })).toHaveCount(0);

    await context.setOffline(true);
    // RootLayout asks for a list it doesn't hold on every page, and offline that fetch is held
    // from its start. The script's click presses nothing and moves no focus, so the panel stays open.
    await page.locator('footer a[href="/terms"]').evaluate(a => (a as HTMLAnchorElement).click());
    await expect(heading(page, 'Terms of Service')).toBeVisible();
    await expectWaiting(page, panel);
    expect(asked, 'held, not sent').toBe(4);

    await context.setOffline(false);
    await expect(panel.getByRole('link')).toContainText(LABEL);
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)');
    expect(asked).toBe(5);
    expect(seen, 'one request, in the same document').toEqual({ api: 1, documents: 0 });
    expect(await sameDocument(page)).toBe(true);
    expect(await emptyShown(page), 'the open panel never said it had nothing').toBe(false);
  });
});
