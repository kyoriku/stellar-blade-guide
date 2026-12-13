import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { readFixtures, type Fixtures } from '../helpers/db';
import { holdRoute } from '../helpers/route';
import { BULK_COPY } from '../../client/src/constants/bulkProgressCopy';
import { CRASH_TITLE } from '../../client/src/constants/errorCopy';
import { isCaughtCrashLine } from '../helpers/crash';

// Past its limit a browser refuses history calls: Safari throws a SecurityError after 100 in
// 10 seconds, the router's own included. A Contents jump and Back to top rewrite the address
// after they scroll, so a refused rewrite leaves the scroll standing and the address as it was,
// with nothing thrown. The phone drawer jumps in a layout effect, where a throw took the page to
// its error screen. React Router's replace lets the throw through where its push catches it, so
// every router replace goes through replaceRoute, which loads the address instead, or stays.

const LEVEL = '/levels/eidos-7';
const SECTION = 'parking-tower';

const crashPage = (page: Page) => page.getByRole('heading', { name: CRASH_TITLE, exact: true });

// Uncaught errors, and React's console line for a caught crash, from here on.
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (isCaughtCrashLine(m)) errors.push(m.text());
  });
  return errors;
}

// From here on every replaceState throws as Safari's does past its limit, and is counted.
const refuseHistory = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { refused: number };
  w.refused = 0;
  History.prototype.replaceState = function () {
    w.refused += 1;
    throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError');
  };
});
const refusedCalls = (page: Page) => page.evaluate(() => (window as unknown as { refused: number }).refused);

const sectionTop = (page: Page) => page.evaluate((id) =>
  Math.round(document.getElementById(id)!.getBoundingClientRect().top), SECTION);

// The Contents jump and Back to top start on the level page.
async function openLevel(context: BrowserContext, page: Page) {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  await page.goto(LEVEL);
  await expect(page.locator('section[id] article[id]').first()).toBeVisible();
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.beforeEach(async ({ context, page }) => openLevel(context, page));

  test('a Contents jump lands with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    const contents = page.getByRole('button', { name: 'Open table of contents', exact: true });
    await contents.click();
    // The drawer's copy of the entry: the sidebar's is display:none below lg.
    const entry = page.locator(`a[href="#${SECTION}"]:not(aside a)`);
    await expect(entry).toBeVisible();

    await refuseHistory(page);
    await entry.click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect(crashPage(page)).toHaveCount(0);
    await expect.poll(() => sectionTop(page)).toBe(81);
    await expect(contents).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });

  test('Back to top scrolls up with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    await page.evaluate(() => window.scrollTo(0, 1500));
    const backToTop = page.getByRole('button', { name: 'Back to top', exact: true });
    await expect(backToTop).toBeVisible();

    await refuseHistory(page);
    await backToTop.click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });
});

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test.beforeEach(async ({ context, page }) => openLevel(context, page));

  test('a Contents jump lands with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    await refuseHistory(page);
    await page.locator(`aside a[href="#${SECTION}"]`).click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect.poll(() => sectionTop(page)).toBe(97);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });

  test('Back to top scrolls up with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    await page.evaluate(() => window.scrollTo(0, 1500));
    const backToTop = page.locator('aside button[aria-label="Back to top"]');
    await expect(backToTop).toHaveCSS('opacity', '1');

    await refuseHistory(page);
    await backToTop.click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });
});

// ── Router replaces ─────────────────────────────────────────────────────────────────────────────

const signInHeading = (page: Page) => page.getByRole('heading', { name: 'Welcome back', exact: true });
const accountMenu = (page: Page) => page.getByRole('button', { name: 'Account menu' });

// An in-app move to a path, as a link makes: pushState works past the limit's replaceState here.
const pushInApp = (page: Page, path: string, state: unknown = null) => page.evaluate(([p, st]) => {
  history.pushState(st, '', p);
  window.dispatchEvent(new PopStateEvent('popstate', { state: st }));
}, [path, state] as const);

// Fresh after a load, so nothing an earlier page refused carries over.
const navigationType = (page: Page) => page.evaluate(() =>
  (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type);

test.describe('a refused router replace', () => {
  let fx: Fixtures;
  let ip: string;
  const users: TestUser[] = [];
  test.beforeAll(() => { fx = readFixtures(); });
  test.beforeEach(async ({ context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
  });
  test.afterEach(async ({ page }) => {
    for (const user of users.splice(0)) await apiDeleteUser(page, user, ip);
  });

  // Registered through the API, which also sets the refresh cookie; `signedIn` restores the session at load.
  async function newUser(page: Page, name: string, signedIn = false): Promise<TestUser> {
    const user = makeUser(fx.token, name);
    await apiRegister(page, user, ip);
    users.push(user);
    if (signedIn) await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    return user;
  }

  test.describe('the search and links to the page already open', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test('a search pick of the page already open stays put, by Enter and by a click', async ({ page }) => {
      const errors = watchErrors(page);
      await page.route('**/api/search/**', route => route.fulfill({ json: { query: 'eidos', total: 1, results: [
        { kind: 'level', id: 1, title: 'Eidos 7', snippet: null, navigation_url: LEVEL, score: 4 }] } }));
      await page.goto(LEVEL);
      await expect(page.locator('section[id] article[id]').first()).toBeVisible();
      await page.mouse.move(5, 700);
      await refuseHistory(page);

      const box = page.getByPlaceholder('Search…');
      for (const pick of ['Enter', 'click'] as const) {
        await page.keyboard.press('Control+k');
        await box.fill('eidos');
        const option = page.getByRole('option', { name: /Eidos 7/ });
        await expect(option).toHaveAttribute('aria-selected', 'true');
        const before = await refusedCalls(page);
        if (pick === 'Enter') await box.press('Enter');
        else await option.click();
        await expect.poll(() => refusedCalls(page)).toBe(before + 1);
        await expect(box).toBeHidden();
      }
      await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
      expect(await navigationType(page)).toBe('navigate');
      expect(errors).toEqual([]);
    });

    // React Router's Link replaces the entry, and its refused write escapes the click uncaught:
    // the page stays as it was, with no error screen.
    test('a link to the page already open stays put', async ({ page }) => {
      const errors = watchErrors(page);
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await refuseHistory(page);
      await page.getByRole('link', { name: 'Stellar Blade Guide' }).first().click();
      await expect.poll(() => refusedCalls(page)).toBe(1);
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(crashPage(page)).toHaveCount(0);
      expect(errors).toEqual(['Attempt to use history.replaceState() more than 100 times per 10 seconds']);
    });
  });

  test('a link to an address with capitals loads its lowercase spelling, leaving no entry behind', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await refuseHistory(page);
    await pushInApp(page, '/Levels/Eidos-7');
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Eidos 7' })).toBeVisible();
    expect(await navigationType(page)).toBe('navigate');
    await expect(crashPage(page)).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test('a signed-out reader sent to sign in gets there by a load, leaving no entry behind', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await refuseHistory(page);
    await pushInApp(page, '/settings');
    await expect(page).toHaveURL(/\/login$/);
    await expect(signInHeading(page)).toBeVisible();
    await expect(crashPage(page)).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test("the sign-in page keeps a refusal's notice when its tidy-up is refused", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await refuseHistory(page);
    await pushInApp(page, '/login?oauth_error=failed&provider=google');
    await expect(signInHeading(page)).toBeVisible();
    await expect(page.locator('form div.text-red-400')).toHaveText("We couldn't complete Google sign-in. Please try again.");
    // Twice in the dev build, whose StrictMode runs the effect again.
    await expect.poll(() => refusedCalls(page)).toBeGreaterThan(0);
    await expect(page).toHaveURL(/\/login\?oauth_error=failed&provider=google$/);
    expect(errors).toEqual([]);
  });

  test('a sign-in lands by a load, signed in', async ({ page }) => {
    const errors = watchErrors(page);
    const user = await newUser(page, 'rh_login');
    await page.goto(LEVEL);
    await page.getByRole('link', { name: 'Sign in', exact: true }).first().click();
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    await refuseHistory(page);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(accountMenu(page)).toBeVisible();
    expect(await navigationType(page)).toBe('navigate');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a sign-up lands by a load, signed in', async ({ page }) => {
    const errors = watchErrors(page);
    const user = makeUser(fx.token, 'rh_register');
    users.push(user);
    await page.goto('/register');
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Username').fill(user.username);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    await refuseHistory(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(accountMenu(page)).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a Google or Discord return lands by a load, signed in', async ({ page }) => {
    const errors = watchErrors(page);
    await newUser(page, 'rh_oauth');
    await page.goto('/login');
    await page.evaluate((to) => localStorage.setItem('oauth_redirect', to), LEVEL);
    const refresh = await holdRoute(page, '**/api/auth/refresh');
    await page.goto('/oauth/callback?token=x');
    await refresh.seen;
    await refuseHistory(page);
    refresh.release();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(accountMenu(page)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a return whose sign-in failed reaches the sign-in page's notice by a load", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/login');
    let answer!: () => void;
    const answered = new Promise<void>(resolve => { answer = resolve; });
    let arrived!: () => void;
    const seen = new Promise<void>(resolve => { arrived = resolve; });
    await page.route('**/api/auth/refresh', async route => {
      arrived();
      await answered;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Service temporarily unavailable"}' });
    }, { times: 1 });
    await page.goto('/oauth/callback?token=x');
    await seen;
    await refuseHistory(page);
    answer();
    await expect(page).toHaveURL(/\/login\?oauth_error=failed$/);
    await expect(page.locator('form div.text-red-400')).toHaveText("We couldn't complete sign-in. Please try again.");
    expect(errors).toEqual([]);
  });

  test('a return with no token reaches the sign-in page by a load', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await refuseHistory(page);
    await pushInApp(page, '/oauth/callback');
    await expect(page).toHaveURL(/\/login$/);
    await expect(signInHeading(page)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a deleted account lands on the home page by a load', async ({ page }) => {
    const errors = watchErrors(page);
    const user = await newUser(page, 'rh_delete', true);
    // Answered here, so the account stays for the clean-up.
    await page.route('**/api/users/me', route =>
      route.request().method() === 'DELETE' ? route.fulfill({ status: 204 }) : route.fallback());
    await page.goto('/settings');
    await page.getByLabel(`Type ${user.username} to confirm`).fill(user.username);
    await refuseHistory(page);
    await page.getByRole('button', { name: 'Delete my account', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(crashPage(page)).toHaveCount(0);
    expect(await navigationType(page)).toBe('navigate');
    expect(errors).toEqual([]);
    await page.unroute('**/api/users/me');
  });

  test('a password reset reaches the sign-in page by a load', async ({ page }) => {
    const errors = watchErrors(page);
    await page.route('**/api/auth/reset-password', route => route.fulfill({ status: 204 }));
    await page.goto('/reset-password?token=e2e-not-a-token');
    await page.getByLabel('New password', { exact: true }).fill('e2e-Password-456');
    await refuseHistory(page);
    await page.getByRole('button', { name: 'Update password', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Password updated', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });
    await expect(signInHeading(page)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("Manage progress opens from the tip's arrival with its tidy-up refused", async ({ page }) => {
    const errors = watchErrors(page);
    await newUser(page, 'rh_bulk', true);
    await page.goto('/progress');
    const toggle = page.getByRole('button', { name: BULK_COPY.heading, exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await refuseHistory(page);
    await pushInApp(page, '/progress', { usr: { manageProgress: 'level:Eidos 7' }, key: 'e2earr1', idx: 1 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect(crashPage(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
