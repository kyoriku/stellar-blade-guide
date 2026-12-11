import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { readFixtures, type Fixtures } from '../helpers/db';
import { holdRoute } from '../helpers/route';

// A sign-in, a sign-up, a Google or Discord return, a password reset, and Settings' sign-outs and
// deletion each move the page once their answer is in. A reader who has moved to another page
// meanwhile stays there (what they asked for still happens), and a return to the page they left
// goes on to where it would have landed, leaving no sign-in page behind.

const LEVEL = '/levels/eidos-7';
let fx: Fixtures;
test.beforeAll(() => { fx = readFixtures(); });

const accountMenu = (page: Page) => page.getByRole('button', { name: 'Account menu' });
const signInLink = (page: Page) => page.locator('nav').first().getByRole('link', { name: 'Sign in', exact: true });
const levelsLink = (page: Page) => page.locator('nav').first().getByRole('link', { name: 'Levels', exact: true });
const main = (page: Page) => page.locator('main');

// Moves on to the Levels page by the navbar, as a reader would while the answer is out.
async function moveOn(page: Page) {
  await page.mouse.move(5, 700);
  await levelsLink(page).click();
  await expect(page).toHaveURL(/\/levels$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Levels' })).toBeVisible();
}

// Each `method` request to `url` waits for release, then gets this answer instead of the server's.
async function holdAnswer(page: Page, method: string, url: string, answer: { status: number; json?: unknown }) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let arrived!: () => void;
  const seen = new Promise<void>(resolve => { arrived = resolve; });
  await page.route(url, async route => {
    if (route.request().method() !== method) return route.fallback();
    arrived();
    await held;
    await route.fulfill(answer.json === undefined ? { status: answer.status } : { status: answer.status, json: answer.json });
  });
  return { release, seen };
}

let ip: string;
const users: TestUser[] = [];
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

test.describe('the sign-in pages', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // From the level page, so the sign-in returns there.
  async function startSignIn(page: Page, user: TestUser) {
    await page.goto(LEVEL);
    await signInLink(page).click();
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    const login = await holdRoute(page, '**/api/auth/login');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await login.seen;
    return login;
  }

  test('a sign-in that lands after the reader has moved on leaves them there, and Back goes on to its landing', async ({ page }) => {
    const user = await newUser(page, 'll_login');
    const login = await startSignIn(page, user);
    await moveOn(page);
    login.release();
    await expect(accountMenu(page)).toBeVisible();
    await expect(page).toHaveURL(/\/levels$/);

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Eidos 7' })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await page.goForward();
    await page.goForward();
    await expect(page).toHaveURL(/\/levels$/);
  });

  test('a sign-in still lands for a reader who went away and came back before it did', async ({ page }) => {
    const user = await newUser(page, 'll_back');
    const login = await startSignIn(page, user);
    await moveOn(page);
    await page.goBack();
    await expect(page).toHaveURL(/\/login$/);
    login.release();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(accountMenu(page)).toBeVisible();
  });

  test('a sign-up that lands after the reader has moved on leaves them there, and Back goes on to its landing', async ({ page }) => {
    const user = makeUser(fx.token, 'll_register');
    users.push(user);
    await page.goto('/register');
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Username').fill(user.username);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    const register = await holdRoute(page, '**/api/auth/register');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await register.seen;
    await moveOn(page);
    register.release();
    await expect(accountMenu(page)).toBeVisible();
    await expect(page).toHaveURL(/\/levels$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(accountMenu(page)).toBeVisible();
  });

  test('a Google or Discord return that lands after the reader has moved on leaves them there, and Back goes on to the stored page', async ({ page }) => {
    await newUser(page, 'll_oauth');
    await page.goto('/login');
    await page.evaluate((to) => localStorage.setItem('oauth_redirect', to), LEVEL);
    const refreshes: string[] = [];
    page.on('request', r => { if (r.url().includes('/api/auth/refresh')) refreshes.push(r.url()); });
    const refresh = await holdRoute(page, '**/api/auth/refresh');
    await page.goto('/oauth/callback?token=x');
    await refresh.seen;
    await moveOn(page);
    refresh.release();
    await expect(accountMenu(page)).toBeVisible();
    await expect(page).toHaveURL(/\/levels$/);
    expect(await page.evaluate(() => localStorage.getItem('oauth_redirect'))).toBeNull();

    const sent = refreshes.length;
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Eidos 7' })).toBeVisible();
    await expect(accountMenu(page)).toBeVisible();
    expect(refreshes.length, 'no second refresh').toBe(sent);
  });

  test('a password reset that lands after the reader has moved on leaves them there, and Back goes on to sign in', async ({ page }) => {
    await page.clock.install();
    await page.route('**/api/auth/reset-password', route => route.fulfill({ status: 204 }));
    await page.goto('/reset-password?token=e2e-not-a-token');
    await page.getByLabel('New password', { exact: true }).fill('e2e-Password-456');
    await page.getByRole('button', { name: 'Update password', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Password updated', exact: true })).toBeVisible();
    await moveOn(page);
    await page.clock.fastForward(4000);
    await expect(page.getByRole('heading', { level: 1, name: 'Levels' })).toBeVisible();
    await expect(page).toHaveURL(/\/levels$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeVisible();
  });
});

test.describe('Settings', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // From the home page by the account menu, so Settings has a page before it.
  async function openSettings(page: Page) {
    await page.goto('/');
    await accountMenu(page).click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Account Settings' })).toBeVisible();
  }

  async function changePassword(page: Page) {
    await main(page).getByLabel('Current password', { exact: true }).fill('e2e-Password-123');
    await main(page).getByLabel('New password', { exact: true }).fill('e2e-Password-456');
    await main(page).getByRole('button', { name: 'Update password', exact: true }).click();
  }

  const signOutAll = (page: Page) => main(page).getByRole('button', { name: 'Sign out', exact: true });

  test('a password change replaces Settings with the sign-in page', async ({ page }) => {
    await newUser(page, 'll_pw_stay', true);
    // Answered here, so the password stays for the clean-up.
    await page.route('**/api/auth/change-password', route => route.fulfill({ json: {} }));
    await openSettings(page);
    await changePassword(page);
    await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });
    await expect(signInLink(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test('a password change that lands after the reader has moved on signs out and leaves them there', async ({ page }) => {
    await newUser(page, 'll_pw_moved', true);
    const change = await holdAnswer(page, 'POST', '**/api/auth/change-password', { status: 200, json: {} });
    await openSettings(page);
    await changePassword(page);
    await change.seen;
    await moveOn(page);
    change.release();
    await expect(signInLink(page)).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/levels$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/login$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test('signing out of all devices replaces Settings with the sign-in page', async ({ page }) => {
    await newUser(page, 'll_all_stay', true);
    await openSettings(page);
    await signOutAll(page).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(signInLink(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test('signing out of all devices still signs this tab out quietly when the sign-out request fails', async ({ page }) => {
    await newUser(page, 'll_all_offline', true);
    const pageErrors: string[] = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.route('**/api/auth/logout', route => route.abort());
    await openSettings(page);
    const failed = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === '/api/auth/logout');
    await signOutAll(page).click();
    await failed;
    await expect(page).toHaveURL(/\/login$/);
    await expect(signInLink(page)).toBeVisible();
    // An unhandled rejection is reported in a task queued after the one that rejected, so two tasks on it has been.
    await page.evaluate(() => new Promise(resolve => setTimeout(() => setTimeout(resolve, 0), 0)));
    expect(pageErrors).toEqual([]);
  });

  test('signing out of all devices after the reader has moved on signs out and leaves them there', async ({ page }) => {
    await newUser(page, 'll_all_moved', true);
    await openSettings(page);
    const logoutAll = await holdRoute(page, '**/api/auth/logout-all');
    await signOutAll(page).click();
    await logoutAll.seen;
    await moveOn(page);
    logoutAll.release();
    await expect(signInLink(page)).toBeVisible();
    await expect(page).toHaveURL(/\/levels$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('an account deleted after the reader has moved on leaves them there, and Back goes on to the home page', async ({ page }) => {
    const user = await newUser(page, 'll_delete', true);
    // Answered here, so the account stays for the clean-up.
    const remove = await holdAnswer(page, 'DELETE', '**/api/users/me', { status: 204 });
    await openSettings(page);
    await page.getByLabel(`Type ${user.username} to confirm`).fill(user.username);
    await page.getByRole('button', { name: 'Delete my account', exact: true }).click();
    await remove.seen;
    await moveOn(page);
    remove.release();
    await expect(signInLink(page)).toBeVisible();
    await expect(page).toHaveURL(/\/levels$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toHaveCount(0);
  });
});
