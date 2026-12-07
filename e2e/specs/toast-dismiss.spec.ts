import { test, expect, type Page } from '@playwright/test';
import { readFixtures, type Fixtures } from '../helpers/db';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { EDGE } from '../helpers/edge';
import { ringOn } from '../helpers/activation';
import { tabStartsHere } from '../helpers/scroll';

// A toast's Dismiss takes the toast away with focus on it, so focus goes on: to the next toast's
// Dismiss, or the one before, else back to what had focus before it came into the toasts if that
// still shows below the navbar, else nowhere, with the next Tab starting where the reader is. The
// ring shows after a key, not after a click. The toasts here are two failed saves.

let fx: Fixtures;

const toasts = (page: Page) => page.getByRole('status').locator(':scope > div');
const dismiss = (page: Page) => page.getByRole('status').getByRole('button', { name: 'Dismiss' });
const box = (page: Page, id: number | string) =>
  page.locator(`article#collectible-${id}`).getByRole('button', { name: /Mark as/ });

test.describe('Dismiss', () => {
  let ip: string;
  let user: TestUser;
  let seq = 0;
  let otherId: string;

  test.beforeAll(() => {
    fx = readFixtures();
  });

  test.beforeEach(async ({ page, context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    user = makeUser(fx.token, `td${++seq}`);
    await apiRegister(page, user, ip);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    const progressLoaded = page.waitForResponse(r =>
      new URL(r.url()).pathname === '/api/progress' && r.request().method() === 'GET' && r.status() === 200);
    await page.goto('/levels/eidos-7');
    await progressLoaded;
    const other = page.locator(`section[id] article[id]:not(#collectible-${fx.collectibleId})`).first();
    otherId = (await other.getAttribute('id'))!.replace('collectible-', '');
    // Each save fails, with its own words, so the toasts don't merge.
    await page.route(`**/api/progress/${fx.collectibleId}`, route => route.fulfill({ status: 500, body: '' }));
    await page.route(`**/api/progress/${otherId}`, route => route.fulfill(EDGE.challenge403()));
  });

  test.afterEach(async ({ page }) => {
    await apiDeleteUser(page, user, ip);
  });

  test('by key, gives focus to the other toast, then back to where it came from, with the ring', async ({ page }) => {
    await box(page, fx.collectibleId).click();
    await expect(toasts(page)).toHaveCount(1);
    await box(page, otherId).click();
    await expect(toasts(page)).toHaveCount(2);
    await expect(box(page, otherId)).toBeFocused();

    await dismiss(page).first().focus();
    await page.keyboard.press('Enter');
    await expect(toasts(page)).toHaveCount(1);
    await expect(dismiss(page)).toBeFocused();
    expect(await ringOn(dismiss(page)), 'the ring on the other toast').toBe(true);

    await page.keyboard.press('Enter');
    await expect(toasts(page)).toHaveCount(0);
    await expect(box(page, otherId)).toBeFocused();
    expect(await ringOn(box(page, otherId)), 'the ring back where it came from').toBe(true);
  });

  test('by click, gives focus back to where it came from, with no ring', async ({ page }) => {
    await box(page, fx.collectibleId).click();
    await expect(toasts(page)).toHaveCount(1);
    await dismiss(page).click();
    await expect(toasts(page)).toHaveCount(0);
    await expect(box(page, fx.collectibleId)).toBeFocused();
    expect(await ringOn(box(page, fx.collectibleId))).toBe(false);
  });

  test('with where it came from out of sight, leaves focus on nothing and the next Tab starts where the reader is', async ({ page }) => {
    await box(page, fx.collectibleId).click();
    await expect(toasts(page)).toHaveCount(1);
    await dismiss(page).focus();
    await page.evaluate(() => window.scrollBy(0, 3000));
    await page.keyboard.press('Enter');
    await expect(toasts(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement === document.body), 'focus on nothing').toBe(true);
    await tabStartsHere(page);
  });
});
