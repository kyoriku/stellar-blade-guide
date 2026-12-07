import { test, expect, type Page } from '@playwright/test';
import { readFixtures, createCommentThread, deleteFixtureComments, insertReplyNotification, type Fixtures } from '../helpers/db';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { settle } from '../helpers/scroll';

// The mouse's Back button goes back on release, but its press came first: each open desktop panel
// closed on it as on any press outside, and the press moved focus to whatever was under the
// pointer, so the Back that followed found no panel to give focus back from. Now a history
// button's press leaves the panel open with focus in it (its mousedown's default prevented, never
// its pointerdown's), and the popstate closes it and gives focus to its button, as Escape does.
// Pressed over a card, which takes focus from a press, through the devtools protocol, as a real
// mouse sends it: the press, then the release, which goes back.

let fx: Fixtures;

async function pressHistoryButton(page: Page, button: 'back' | 'forward', x = 900, y = 600) {
  const cdp = await page.context().newCDPSession(page);
  const buttons = button === 'back' ? 8 : 16;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 });
  await cdp.detach();
}

const PANELS: { name: string; button: (page: Page) => ReturnType<Page['getByRole']>; open: (page: Page) => Promise<void> }[] = [
  {
    name: 'a nav menu',
    button: page => page.getByRole('button', { name: 'Toggle collectibles menu' }),
    open: async page => {
      await page.getByRole('button', { name: 'Toggle collectibles menu' }).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
    },
  },
  {
    name: "the bell's panel",
    button: page => page.getByRole('button', { name: /^Notifications/ }),
    open: async page => {
      await page.getByRole('button', { name: /^Notifications/ }).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
    },
  },
  {
    name: 'the account menu',
    button: page => page.getByRole('button', { name: 'Account menu' }),
    open: async page => {
      await page.getByRole('button', { name: 'Account menu' }).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menuitem').first()).toBeFocused();
    },
  },
  {
    name: 'the search',
    button: page => page.getByRole('button', { name: 'Search (Ctrl+K)' }),
    open: async page => {
      await page.getByRole('button', { name: 'Search (Ctrl+K)' }).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.type('nano');
    },
  },
];

test.describe("the mouse's history buttons over an open desktop panel", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  let ip: string;
  let user: TestUser;
  let seq = 0;

  test.beforeAll(() => {
    fx = readFixtures();
  });

  test.beforeEach(async ({ page, context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    user = makeUser(fx.token, `hb${++seq}`);
    await apiRegister(page, user, ip);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    // An unread reply, so the bell's panel holds a control to focus.
    const { replyId } = await createCommentThread(fx, user.username);
    await insertReplyNotification(fx, user.username, replyId);
    const progress = page.waitForResponse(r => r.url().endsWith('/api/progress') && r.request().method() === 'GET' && r.status() === 200);
    await page.goto('/');
    await progress;
    // A second entry of the site, so Back stays in it.
    await page.locator('a[href="/levels/eidos-7"]:visible').first().click();
    await expect(page.locator('section[id] article[id]').first()).toBeVisible();
    await page.mouse.move(5, 700);
  });

  test.afterEach(async ({ page }) => {
    await deleteFixtureComments(fx);
    await apiDeleteUser(page, user, ip);
  });

  for (const panel of PANELS) {
    test(`Back closes ${panel.name} and gives focus to its button`, async ({ page }) => {
      await panel.open(page);
      expect(await page.evaluate(() => document.activeElement?.closest('nav') !== null), 'focus in the bar').toBe(true);
      await pressHistoryButton(page, 'back');
      await expect(page).toHaveURL(/\/$/);
      await expect(panel.button(page)).toBeFocused();
      await expect(panel.button(page)).not.toHaveAttribute('aria-expanded', 'true');
    });
  }

  test('Forward with nowhere to go leaves the panel open with focus in it', async ({ page }) => {
    const arrow = page.getByRole('button', { name: 'Toggle collectibles menu' });
    await PANELS[0].open(page);
    const item = await page.evaluate(() => document.activeElement?.textContent);
    await pressHistoryButton(page, 'forward');
    await settle(page);
    await expect(page).toHaveURL(/\/levels\/eidos-7$/);
    await expect(arrow).toHaveAttribute('aria-expanded', 'true');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(item);
  });
});
