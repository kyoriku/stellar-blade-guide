import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { cardsShow } from '../helpers/scroll';
import { chromeNames } from '../helpers/accessibility';

// On a touch screen ((pointer: coarse): phones and iPads) a gallery image more than 2.5 screens
// above or below the window lets go of its file, src and srcset removed, so iOS can free the
// decoded bitmap, and takes it back as it comes within range (hooks/useImageRelease.ts): long
// pages, with every image decoded, killed iPhone tabs on a pinch zoom. A desktop keeps every
// image. Image requests are answered with a placeholder and recorded. No WebKit runs here, so
// whether iOS frees the memory is the user's check, on the phone preview, and so is the order the
// hook changes the attributes in, which only WebKit loads between (Chromium's lazy loading waits).

// A 1x1 PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

// A gallery tile's image (button.group alone also finds the phone menu's).
const TILE = 'button.aspect-video';
const TILE_IMG = `${TILE} img`;
// KEEP_MARGIN in hooks/useImageRelease.ts, in screens.
const MARGIN = 2.5;
// A tile this close to the range's edge, in screens, is left out of the in-or-out checks.
const EDGE = 0.02;

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

// Answers every image request with the placeholder, recording each URL.
async function servePlaceholders(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route('https://img.stellarbladeguide.com/**', route => {
    asked.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
  });
  return asked;
}

// Scrolls to the page's end two screens at a time, so every image comes within range on the way.
async function scrollToEnd(page: Page) {
  let last = -1;
  for (;;) {
    const y = await page.evaluate(() => { window.scrollBy(0, window.innerHeight * 2); return window.scrollY; });
    await page.waitForTimeout(100);
    if (y === last) return;
    last = y;
  }
}

interface Tile {
  top: number;
  bottom: number;
  pageTop: number;
  height: number;
  src: boolean;
  srcset: boolean;
  released: boolean;
  opacity: string;
  offers: string[];
}

// Every tile image: where it sits against the window, in screens, its box on the page, and its files.
const tiles = (page: Page) => page.evaluate(selector => [...document.querySelectorAll<HTMLImageElement>(selector)].map(img => {
  const r = img.getBoundingClientRect();
  return {
    top: r.top / window.innerHeight,
    bottom: r.bottom / window.innerHeight,
    pageTop: Math.round(r.top + window.scrollY),
    height: Math.round(r.height),
    src: img.hasAttribute('src'),
    srcset: img.hasAttribute('srcset'),
    released: img.hasAttribute('data-released'),
    opacity: getComputedStyle(img).opacity,
    offers: img.srcset ? img.srcset.split(', ').map(entry => entry.split(' ')[0]) : [],
  };
}), TILE_IMG) as Promise<Tile[]>;

const inRange = (t: Tile) => t.bottom > -MARGIN + EDGE && t.top < 1 + MARGIN - EDGE;
const outOfRange = (t: Tile) => t.bottom < -MARGIN - EDGE || t.top > 1 + MARGIN + EDGE;

// The tiles holding the wrong state for where they sit: files out of range, none in range.
const misplaced = async (page: Page) => (await tiles(page)).flatMap((t, i) => {
  if (inRange(t) && !(t.src && t.srcset && !t.released)) return [`tile ${i} in range has no file`];
  if (outOfRange(t) && (t.src || t.srcset || !t.released)) return [`tile ${i} out of range kept its file`];
  return [];
});

test.describe('a touch phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true });

  test('after scrolling the whole of Xion, only images within 2.5 screens of the window hold a file', async ({ page }) => {
    await servePlaceholders(page);
    await page.goto('/levels/xion');
    await cardsShow(page);
    const before = await tiles(page);
    expect(before.length).toBeGreaterThan(300);
    await scrollToEnd(page);
    await expect.poll(() => misplaced(page)).toEqual([]);
    const after = await tiles(page);
    const holding = after.filter(t => t.src);
    expect(holding.length, 'tiles holding a file').toBeGreaterThan(0);
    expect(holding.length, 'tiles holding a file').toBeLessThan(30);
    // Nothing moved: every tile keeps its box, and a released one draws nothing (its alt included).
    expect(after.map(t => [t.pageTop, t.height])).toEqual(before.map(t => [t.pageTop, t.height]));
    expect(new Set(after.filter(t => t.released).map(t => t.opacity))).toEqual(new Set(['0']));
    // A released tile keeps its image's alt as its name.
    const [firstName] = await chromeNames(page, TILE);
    const firstAlt = await page.locator(TILE_IMG).first().getAttribute('alt');
    expect(after[0].released).toBe(true);
    expect(firstName).toBe(firstAlt);
  });

  test('a released image takes its file back and shows it as it comes within range', async ({ page }) => {
    await servePlaceholders(page);
    await page.goto('/levels/xion');
    await cardsShow(page);
    await scrollToEnd(page);
    await expect.poll(async () => (await tiles(page))[0].released).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => misplaced(page)).toEqual([]);
    const first = page.locator(TILE_IMG).first();
    await first.evaluate(img => (img as HTMLImageElement).decode());
    await expect(first).toHaveCSS('opacity', '1');
    // The tiles at the end let go in turn.
    expect((await tiles(page)).at(-1)!.released).toBe(true);
  });

  test('a Contents jump far down on Eidos 7 asks only for the images near where it lands', async ({ page }) => {
    const asked = await servePlaceholders(page);
    await page.goto('/levels/eidos-7');
    await cardsShow(page);
    await expect.poll(() => misplaced(page)).toEqual([]);
    // Until the first screens' loads are over.
    await expect.poll(async () => {
      const n = asked.length;
      await page.waitForTimeout(500);
      return asked.length === n;
    }).toBe(true);
    const sinceLoad = asked.length;
    await page.getByRole('button', { name: 'Open table of contents', exact: true }).click();
    const drawer = page.locator('nav:has(> div > button[aria-label="Close table of contents"])');
    await expect(drawer).not.toHaveAttribute('inert');
    await drawer.locator('a').last().click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(10_000);
    await expect.poll(() => misplaced(page)).toEqual([]);
    await page.waitForTimeout(500);
    const now = await tiles(page);
    const jumpAsked = asked.slice(sinceLoad);
    expect(jumpAsked.length, 'images asked for at the landing').toBeGreaterThan(0);
    // Each file asked for since the jump is one a tile holding its file within range offers.
    const nearby = new Set(now.filter(t => t.srcset && inRange(t)).flatMap(t => t.offers));
    expect(jumpAsked.filter(url => !nearby.has(url))).toEqual([]);
  });
});

test.describe('an iPad in landscape', () => {
  // Wider than the desktop layout's 1024px, with a touch screen.
  test.use({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true });

  test('lets far-off images go too', async ({ page }) => {
    await servePlaceholders(page);
    await page.goto('/levels/xion');
    await cardsShow(page);
    await scrollToEnd(page);
    await expect.poll(() => misplaced(page)).toEqual([]);
    const after = await tiles(page);
    expect(after.filter(t => t.released).length).toBeGreaterThan(after.length / 2);
  });
});

for (const { name, viewport } of [
  { name: 'a desktop', viewport: { width: 1280, height: 800 } },
  { name: 'a narrow desktop window', viewport: { width: 390, height: 844 } },
]) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: false });

    test('keeps every image after scrolling the whole of Xion', async ({ page }) => {
      await servePlaceholders(page);
      await page.goto('/levels/xion');
      await cardsShow(page);
      await scrollToEnd(page);
      await page.waitForTimeout(500);
      const after = await tiles(page);
      expect(after.length).toBeGreaterThan(300);
      expect(after.filter(t => !t.src || !t.srcset || t.released)).toEqual([]);
    });
  });
}
