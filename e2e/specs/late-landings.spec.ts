import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { readFixtures, type Fixtures } from '../helpers/db';
import { holdRoute } from '../helpers/route';

// A sign-in, a sign-up, a Google or Discord return and a password reset each move the page once
// their answer is in. A reader who has moved to another page meanwhile stays there (what they
// asked for still happens), and a return to the page they left goes on to where it would have
// landed, leaving no sign-in page behind.

const LEVEL = '/levels/eidos-7';
let fx: Fixtures;
test.beforeAll(() => { fx = readFixtures(); });

const accountMenu = (page: Page) => page.getByRole('button', { name: 'Account menu' });
const signInLink = (page: Page) => page.locator('nav').first().getByRole('link', { name: 'Sign in', exact: true });
const levelsLink = (page: Page) => page.locator('nav').first().getByRole('link', { name: 'Levels', exact: true });

// Moves on to the Levels page by the navbar, as a reader would while the answer is out.
async function moveOn(page: Page) {
  await page.mouse.move(5, 700);
  await levelsLink(page).click();
  await expect(page).toHaveURL(/\/levels$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Levels' })).toBeVisible();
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
