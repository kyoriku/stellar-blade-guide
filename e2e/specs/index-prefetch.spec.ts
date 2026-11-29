import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// A "View all" link, on the home page or in the mobile nav, warms the card images of the index
// page it opens (usePrefetch's prefetchIndex), which are all that page loads. What it should warm
// is read from the index page itself: each card's chosen file. Every image request is recorded
// and aborted; a level link's warm afterwards is a sentinel, since once its files arrive,
// whatever the first warm asked for has arrived too.

const IMAGES = 'https://img.stellarbladeguide.com/**';
// The level link's warm asks for one -w<width> variant of each stored file.
const stored = (url: string) => url.replace(/-w\d+\.webp$/, '.webp');

// Records each image file asked for while `on`, and aborts every image request.
async function recordImages(page: Page) {
  const record = { on: false, seen: new Set<string>() };
  await page.route(IMAGES, route => {
    if (record.on) record.seen.add(route.request().url());
    return route.abort();
  });
  return record;
}

// The file each of an index page's cards asks for, at this screen.
async function indexFiles(page: Page, path: string): Promise<string[]> {
  await page.goto(path);
  const cards = page.locator('.grid.gap-4 a img');
  await expect(cards.first()).toBeAttached();
  const chosen = () => cards.evaluateAll(imgs => imgs.map(img => (img as HTMLImageElement).currentSrc));
  await expect.poll(async () => (await chosen()).every(Boolean), 'every card has chosen its file').toBe(true);
  return chosen();
}

// The stored files of a level page's first three cards, what a plain level link warms.
async function levelTopFiles(page: Page, slug: string): Promise<string[]> {
  const res = await page.request.get(`/api/levels/${slug}`);
  expect(res.status()).toBe(200);
  const locations = (await res.json()) as { collectibles: { images: { url: string }[] }[] }[];
  return locations.flatMap(l => l.collectibles).slice(0, 3).flatMap(c => c.images.map(i => i.url));
}

const missing = (seen: Set<string>, files: string[]) => files.filter(url => !seen.has(url));
const missingStored = (seen: Set<string>, files: string[]) => {
  const asked = new Set([...seen].map(stored));
  return files.filter(url => !asked.has(url));
};
// Whatever was asked for beyond the index page's files, the sentinel's and `own`.
const others = (seen: Set<string>, expected: string[], sentinel: string[], own: string[] = []) =>
  [...seen].filter(url => !expected.includes(url) && !sentinel.includes(stored(url)) && !own.includes(url));

test.describe('the warm a View all link gives, desktop', () => {
  // At 2x an index card picks a wider file than the home page's level strip, so the home page
  // never asks for the Levels page's files itself (at 1x the strip asks for all 10).
  test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  for (const section of ['Levels', 'Walkthroughs']) {
    const path = `/${section.toLowerCase()}`;
    test(`the home page's View all warms the ${section} page's card images`, async ({ page }) => {
      const sentinel = await levelTopFiles(page, 'wasteland');
      const record = await recordImages(page);
      const expected = await indexFiles(page, path);
      await page.goto('/');
      await page.getByRole('heading', { name: 'Browse by Level' }).waitFor();
      record.on = true;
      await page.locator(`a[href="${path}"]:visible`).filter({ hasText: 'View all' }).hover();
      await expect.poll(() => missing(record.seen, expected), "the index page's files").toEqual([]);
      await page.locator('a[href="/levels/wasteland"]:visible').hover();
      await expect.poll(() => missingStored(record.seen, sentinel)).toEqual([]);
      // The home page's own images may still be arriving; they aren't the warm's.
      const own = await page.evaluate(() => [...document.images].map(img => img.currentSrc));
      expect(others(record.seen, expected, sentinel, own), 'nothing else').toEqual([]);
    });
  }
});

test.describe('the warm a View all link gives, mobile nav', () => {
  // At a phone's 3x a card picks another file than a gallery's sizes would, so the sizes count.
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test("a touch on View all Levels warms the Levels page's card images", async ({ page }) => {
    const sentinel = await levelTopFiles(page, 'wasteland');
    const record = await recordImages(page);
    const expected = await indexFiles(page, '/levels');
    await page.goto('/privacy');
    await page.getByRole('button', { name: 'Toggle menu' }).tap();
    const drawer = page.locator('#mobile-menu');
    await drawer.getByRole('button', { name: 'Levels', exact: true }).tap();
    const viewAll = drawer.getByRole('link', { name: 'View all Levels', exact: true });
    await expect(viewAll).toBeVisible();
    record.on = true;
    await viewAll.dispatchEvent('touchstart');
    await expect.poll(() => missing(record.seen, expected), "the index page's files").toEqual([]);
    await drawer.getByRole('link', { name: 'Wasteland', exact: true }).dispatchEvent('touchstart');
    await expect.poll(() => missingStored(record.seen, sentinel)).toEqual([]);
    expect(others(record.seen, expected, sentinel), 'nothing else').toEqual([]);
  });
});
