import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { chromeNames, chromeTree } from '../helpers/accessibility';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// A link reads its own text once. A card's image, whose alt repeats the text beside it, is hidden
// from screen readers and keeps its alt for image search. The names here are Chrome's own.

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
