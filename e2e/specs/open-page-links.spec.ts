import { test, expect, type Page } from '@playwright/test';
import { readFixtures, createCommentThread, deleteFixtureComments, insertReplyNotification, type Fixtures } from '../helpers/db';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { ringOn } from '../helpers/activation';
import { cardsShow } from '../helpers/scroll';

// A link to the page already open, followed while the address carries a tracking query (as a
// link shared from Facebook does), adds no Back step, as it adds none on a plain address: the
// browser's spelling of the address counts, as it does for the search's pick of the open page.
// Focus then goes where the link leaves it: a nav menu's item gives it to the menu's arrow, a
// phone menu link to the menu button, an account menu item to the Account menu button, a link
// with an anchor to what it lands on, the bell's link to the comment, and the rest keep it. From a
// card's own address, a link to the bare page (in text, a nav menu's item, a search result or a phone
// menu link) is a step to the top, where the heading takes focus.

let fx: Fixtures;
const QUERY = '?fbclid=e2e';

const historyLength = (page: Page) => page.evaluate(() => history.length);
const menuButton = (page: Page) => page.getByRole('button', { name: 'Toggle menu', exact: true });
const drawer = (page: Page) => page.locator('#mobile-menu');

// Follows `press` on the page at `path` (opened with the query) and checks it added no Back step
// and left the address without the query.
async function noBackStep(page: Page, path: string, press: () => Promise<void>) {
  const before = await historyLength(page);
  await press();
  await expect(page).toHaveURL(new RegExp(`${path.replace(/[?#]/g, '\\$&')}$`));
  expect(await historyLength(page), 'no Back step').toBe(before);
}

async function openDrawer(page: Page) {
  await menuButton(page).tap();
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer(page)).not.toHaveAttribute('inert');
}

async function openSection(page: Page, label: string) {
  const section = drawer(page).getByRole('button', { name: label, exact: true });
  if (await section.getAttribute('aria-expanded') !== 'true') await section.tap();
  await expect(section).toHaveAttribute('aria-expanded', 'true');
}

// From the fixture card's address on Eidos 7, `pick` follows a link to the bare page: a Back step to
// the top, where the heading takes focus with no ring drawn.
async function headingTakesFocus(page: Page, pick: () => Promise<void>) {
  const before = await historyLength(page);
  await pick();
  await expect(page).toHaveURL(/\/levels\/eidos-7$/);
  expect(await historyLength(page), 'a Back step').toBe(before + 1);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeFocused();
  await expect.poll(() => page.evaluate(() => scrollY), 'at the top').toBe(0);
  expect(await heading.evaluate(el => {
    const style = getComputedStyle(el);
    return style.outlineStyle === 'none' || style.outlineColor === 'rgba(0, 0, 0, 0)';
  }), 'no ring drawn on the heading').toBe(true);
}

const fixtureCard = () => `/levels/eidos-7#collectible-${fx.collectibleId}`;

test.beforeAll(() => {
  fx = readFixtures();
});

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  for (const by of ['key', 'click'] as const) {
    test(`a nav menu's item, by ${by}, gives focus to the menu's arrow`, async ({ page }) => {
      await page.goto(`/collectibles/documents${QUERY}`);
      await cardsShow(page);
      await page.mouse.move(5, 700);
      const arrow = page.getByRole('button', { name: 'Toggle collectibles menu' });
      await arrow.focus();
      await page.keyboard.press('Enter');
      const item = page.locator(`[id="${await arrow.getAttribute('aria-controls')}"]`)
        .getByRole('link', { name: 'Documents', exact: true });
      await noBackStep(page, '/collectibles/documents', async () => {
        if (by === 'key') {
          await item.focus();
          await page.keyboard.press('Enter');
        } else {
          await item.click();
          await page.mouse.move(5, 700);
        }
      });
      await expect(arrow).toBeFocused();
      await expect(arrow).toHaveAttribute('aria-expanded', 'false');
      expect(await ringOn(arrow), 'the ring after a key only').toBe(by === 'key');
    });
  }

  for (const { what, path, link } of [
    { what: "a nav section's own link", path: '/collectibles', link: (page: Page) => page.locator('nav').getByRole('link', { name: 'Collectibles', exact: true }) },
    { what: 'the logo', path: '/', link: (page: Page) => page.locator('nav a[href="/"]').first() },
    { what: 'a footer link', path: '/terms', link: (page: Page) => page.locator('footer').getByRole('link', { name: 'Terms', exact: true }) },
    { what: 'the desktop Sign in', path: '/login', link: (page: Page) => page.locator('nav').getByRole('link', { name: 'Sign in', exact: true }) },
  ]) {
    test(`${what} keeps focus`, async ({ page }) => {
      await page.goto(`${path}${QUERY}`);
      await expect(link(page)).toBeVisible();
      await noBackStep(page, path, () => link(page).click());
      await expect(link(page)).toBeFocused();
    });
  }

  test('a link in text to the card already open lands on it again, its title taking focus', async ({ page }) => {
    await page.goto(`/cosmetics/nano-suits${QUERY}#crew-style`);
    await cardsShow(page);
    const link = page.locator('article a[href="/cosmetics/nano-suits#crew-style"]').first();
    await noBackStep(page, '/cosmetics/nano-suits#crew-style', () => link.click());
    await expect(page.locator('article#crew-style').getByRole('heading')).toBeFocused();
  });

  // From a card's own address, the link to the bare page is a real step: it goes to the top, where
  // the page's heading takes focus, rather than leaving it on the link far below.
  for (const by of ['key', 'click'] as const) {
    test(`a link in text to the bare page, by ${by} from a card's address, goes to the top and gives focus to the heading`, async ({ page }) => {
      const card = fixtureCard();
      await page.goto(card);
      await cardsShow(page);
      const link = page.locator(`article#collectible-${fx.collectibleId}`).getByRole('link', { name: 'Eidos 7 page' });
      await headingTakesFocus(page, async () => {
        if (by === 'key') {
          await link.focus();
          await page.keyboard.press('Enter');
        } else await link.click();
      });

      // Back returns to the card, and a press on the heading later leaves focus on the page.
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${card}$`));
      await expect(page.getByRole('heading', { level: 1 })).not.toHaveAttribute('tabindex');
    });
  }

  // A nav menu opened by its arrow's keys or by hover, its item then pressed or clicked.
  for (const by of ['key', 'click'] as const) {
    test(`a nav menu's item for the bare page, by ${by} from a card's address, gives focus to the heading`, async ({ page }) => {
      await page.goto(fixtureCard());
      await cardsShow(page);
      await page.mouse.move(5, 700);
      const arrow = page.getByRole('button', { name: 'Toggle levels menu' });
      if (by === 'key') {
        await arrow.focus();
        await page.keyboard.press('Enter');
      } else await arrow.hover();
      const item = page.locator(`[id="${await arrow.getAttribute('aria-controls')}"]`)
        .getByRole('link', { name: 'Eidos 7', exact: true });
      await expect(item).toBeVisible();
      await headingTakesFocus(page, async () => {
        if (by === 'key') {
          await item.focus();
          await page.keyboard.press('Enter');
        } else await item.click();
      });
    });
  }

  test("a search result for the bare page, picked from a card's address, gives focus to the heading", async ({ page }) => {
    await page.route('**/api/search/**', route => route.fulfill({
      json: { query: 'e2e', total: 1, results: [{ kind: 'level', id: 1, title: 'Eidos 7', snippet: null, navigation_url: '/levels/eidos-7', score: 4 }] },
    }));
    await page.goto(fixtureCard());
    await cardsShow(page);
    await page.mouse.move(5, 700);
    await page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true }).click();
    await page.getByRole('combobox').fill('e2e');
    const result = page.getByRole('option', { name: /Eidos 7/ });
    await expect(result).toBeVisible();
    await headingTakesFocus(page, () => result.click());
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  for (const by of ['tap', 'key'] as const) {
    test(`a menu link, by ${by}, closes the menu and gives focus to its button`, async ({ page }) => {
      await page.goto(`/levels/eidos-7${QUERY}`);
      await cardsShow(page);
      await openDrawer(page);
      await openSection(page, 'Levels');
      const item = drawer(page).getByRole('link', { name: 'Eidos 7', exact: true });
      await noBackStep(page, '/levels/eidos-7', async () => {
        if (by === 'tap') await item.tap();
        else {
          await item.focus();
          await page.keyboard.press('Enter');
        }
      });
      await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');
      await expect(menuButton(page)).toBeFocused();
      expect(await ringOn(menuButton(page)), 'the ring after a key only').toBe(by === 'key');
    });
  }

  test("a menu link for the bare page, by tap from a card's address, gives focus to the heading", async ({ page }) => {
    await page.goto(fixtureCard());
    await cardsShow(page);
    await openDrawer(page);
    await openSection(page, 'Levels');
    await headingTakesFocus(page, () => drawer(page).getByRole('link', { name: 'Eidos 7', exact: true }).tap());
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');
  });

  for (const { what, path, open, link } of [
    { what: "a section's View all", path: '/levels', open: 'Levels', link: 'View all Levels' },
    { what: 'Sign in', path: '/login', open: null, link: 'Sign in' },
  ]) {
    test(`${what} closes the menu and gives focus to its button`, async ({ page }) => {
      await page.goto(`${path}${QUERY}`);
      await openDrawer(page);
      if (open) await openSection(page, open);
      await noBackStep(page, path, () => drawer(page).getByRole('link', { name: link, exact: true }).tap());
      await expect(menuButton(page)).toBeFocused();
    });
  }
});

test.describe('signed in', () => {
  let ip: string;
  let user: TestUser;
  let seq = 0;
  let replyId: number;

  test.beforeEach(async ({ page, context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    user = makeUser(fx.token, `op${++seq}`);
    await apiRegister(page, user, ip);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    ({ replyId } = await createCommentThread(fx, user.username));
    await insertReplyNotification(fx, user.username, replyId);
  });

  test.afterEach(async ({ page }) => {
    await deleteFixtureComments(fx);
    await apiDeleteUser(page, user, ip);
  });

  test("an account menu's item gives focus to the Account menu button", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/settings${QUERY}`);
    await page.mouse.move(5, 700);
    const account = page.getByRole('button', { name: 'Account menu' });
    await account.focus();
    await page.keyboard.press('Enter');
    const settings = page.getByRole('menuitem', { name: 'Settings' });
    await settings.focus();
    await noBackStep(page, '/settings', () => page.keyboard.press('Enter'));
    await expect(account).toBeFocused();
  });

  test("the phone menu's Settings closes the menu and gives focus to its button", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/settings${QUERY}`);
    await menuButton(page).click();
    await expect(drawer(page)).not.toHaveAttribute('inert');
    await noBackStep(page, '/settings', () => drawer(page).getByRole('link', { name: 'Settings', exact: true }).click());
    await expect(menuButton(page)).toBeFocused();
  });

  test("the bell's link to the comment already open lands on it again, the comment taking focus", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const address = `/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`;
    await page.goto(`${address}${QUERY}#comment-${replyId}`);
    const reply = page.locator(`#comment-${replyId}`);
    await expect(reply).toBeVisible();
    await page.mouse.move(5, 700);
    const bell = page.getByRole('button', { name: /^Notifications/ });
    await bell.focus();
    await page.keyboard.press('Enter');
    const link = page.locator(`[id="${await bell.getAttribute('aria-controls')}"]`).getByRole('link');
    await link.focus();
    await noBackStep(page, `${address}#comment-${replyId}`, () => page.keyboard.press('Enter'));
    await expect(reply).toBeFocused();
  });
});
