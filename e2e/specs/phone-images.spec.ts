import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { cardsShow } from '../helpers/scroll';

// A gallery below 640px asks for at most 213px (SINGLE_SIZES and GRID_SIZES in utils/image.ts), so
// a 3x or 2x phone takes the 640w file, and only a denser phone the 960w: a long page sat at the
// edge of iOS's memory limit with every image decoded at 1200w. Every image request is
// recorded and aborted, since what's under test is which file the browser asks for.

const PAGES = ['/levels/eidos-7', '/cosmetics/nano-suits'];

// The widths asked for of the files the page's cards show, once a few have been asked for.
async function cardWidths(page: Page, asked: string[]): Promise<number[]> {
  await expect.poll(() => asked.length, 'some card images asked for').toBeGreaterThanOrEqual(3);
  const shown = await page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('article img[srcset]')]
    .flatMap(img => img.srcset.split(', ').map(entry => entry.split(' ')[0])));
  return asked.filter(url => shown.includes(url)).map(url => Number(/-w(\d+)\.webp$/.exec(url)![1]));
}

for (const { width, dpr, file } of [
  { width: 390, dpr: 3, file: 640 },
  { width: 430, dpr: 3, file: 640 },
  { width: 320, dpr: 3, file: 640 },
  { width: 390, dpr: 2, file: 640 },
  { width: 412, dpr: 3.5, file: 960 },
]) {
  test.describe(`a ${width}px phone at ${dpr}x`, () => {
    test.use({ viewport: { width, height: 844 }, deviceScaleFactor: dpr, hasTouch: true });

    test.beforeEach(async ({ context }) => {
      await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    });

    for (const path of PAGES) {
      test(`asks for the ${file}w file of every card image on ${path}`, async ({ page }) => {
        const asked: string[] = [];
        await page.route('https://img.stellarbladeguide.com/**', route => {
          asked.push(route.request().url());
          return route.abort();
        });
        await page.goto(path);
        await cardsShow(page);
        // Further down, past the first gallery, which loads eagerly.
        await page.evaluate(() => window.scrollTo(0, 2500));
        const widths = await cardWidths(page, asked);
        expect(widths.length, 'card images asked for').toBeGreaterThanOrEqual(3);
        expect([...new Set(widths)], 'the files asked for').toEqual([file]);
      });
    }
  });
}
