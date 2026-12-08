import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { chromeNames, chromeTree } from '../helpers/accessibility';
import { apiDeleteUser, apiRegister, makeUser, nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { readFixtures, setUserAvatar } from '../helpers/db';

// A link reads its own text once. A card's image, whose alt repeats the text beside it, is hidden
// from screen readers and keeps its alt for image search, as is an avatar beside its username. The
// names here are Chrome's own.

// e2e cannot import the client's JSON constants, so the file is read directly.
const SEO = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', '..', 'client', 'src', 'constants', 'seo.json'), 'utf-8',
));
const INDEXES = ['/', '/levels', '/collectibles', '/upgrades', '/cosmetics', '/walkthroughs'];
const LISTS = Object.keys(SEO.walkthroughTypes).map((slug) => `/walkthroughs/${slug}`);

// A name that starts by saying its first words again: "Eidos 7 Eidos 7".
const repeats = (name: string) => {
  const words = name.split(/\s+/);
  for (let k = 1; k <= words.length / 2; k++) {
    if (words.slice(0, k).join(' ') === words.slice(k, 2 * k).join(' ')) return true;
  }
  return false;
};

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test('no card link reads its title twice, and every card image keeps its alt', async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const url of [...INDEXES, ...LISTS]) {
      await page.goto(url);
      await expect(page.locator('main a img').filter({ visible: true }).first()).toBeVisible();
      const links = (await chromeTree(page)).filter((node) => node.role === 'link');
      expect(links.length, url).toBeGreaterThan(0);
      expect(links.filter((node) => repeats(node.name)).map((node) => node.name), `${url} at ${width}`).toEqual([]);
      const images = await page.locator('main a img').evaluateAll((els) =>
        els.map((el) => ({ alt: el.getAttribute('alt'), hidden: el.getAttribute('aria-hidden') })));
      for (const image of images) {
        expect(image.alt, `${url}: an image keeps its alt`).toBeTruthy();
        expect(image.hidden, `${url}: ${image.alt}`).toBe('true');
      }
    }
  }
});

test('the logo link reads "Stellar Blade Guide" at every width, where its text shows and where it doesn\'t', async ({ page }) => {
  const logo = 'a:has(> img[src$="/favicon.svg"])';
  // 1100 is between lg and xl, where the text is screen-reader-only.
  for (const width of [390, 1100, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/privacy');
    await expect(page.locator(logo)).toBeVisible();
    expect(await chromeNames(page, logo), `at ${width}`).toEqual(['Stellar Blade Guide']);
    await expect(page.locator(`${logo} img`)).toHaveAttribute('alt', 'Stellar Blade Guide Logo');
  }
});

const AVATAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'/%3E";

// The avatars beside a username: no image named by it, and the name said once.
const imagesNamed = async (page: Parameters<typeof chromeTree>[0], name: string) =>
  (await chromeTree(page)).filter((node) => node.role === 'image' && node.name === name).length;

test("a commenter's avatar leaves their name to be read once", async ({ page }) => {
  const url = '/walkthroughs/side-quests/urgent-information';
  const { id } = (await (await page.request.get(`/api${url}`)).json()) as { id: number };
  const created = new Date().toISOString();
  await page.route(`**/api/comments/walkthrough/${id}`, (route) => route.fulfill({ json: [{
    id: 990001, content_type: 'walkthrough', content_id: id, parent_id: null, body: 'E2E comment', is_deleted: false,
    created_at: created, updated_at: created, replies: [],
    user: { id: 1, username: 'e2e_someone', avatar_url: AVATAR, role: 'user' },
  }] }));
  await page.goto(url);
  const avatar = page.locator('#comment-990001 img');
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveAttribute('alt', 'e2e_someone');
  expect(await imagesNamed(page, 'e2e_someone')).toBe(0);
  await expect(page.locator('#comment-990001').getByText('e2e_someone', { exact: true })).toBeVisible();
});

test("the phone menu's avatar leaves the reader's name to be read once", async ({ page, context }) => {
  const ip = nextTestIp();
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
  const user = makeUser(readFixtures().token, 'avatarname');
  await apiRegister(page, user, ip);
  try {
    expect(await setUserAvatar(user.username, AVATAR)).toBe(true);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/privacy');
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    const avatar = page.locator('#mobile-menu img');
    await expect(avatar).toBeVisible();
    await expect(avatar).toHaveAttribute('alt', user.username);
    expect(await imagesNamed(page, user.username)).toBe(0);
  } finally {
    await apiDeleteUser(page, user, ip);
  }
});

