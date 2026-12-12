import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';

// From lg up the Contents panel is pinned below the navbar, its list capped at what the window
// leaves under the panel's heading and Back to top. Below 27rem tall that cap is under 10rem, and
// none at 273px, where Safari zoomed to 175% showed the panel with no list. There the whole pinned
// column scrolls as one instead, its list uncapped; from 27rem up nothing changes.

const PAGES = [
  { what: 'a level page', path: '/levels/eidos-7' },
  { what: 'a type page', path: '/cosmetics/nano-suits' },
  { what: 'a walkthrough page', path: '/walkthroughs/main-story/eye-of-the-hurricane' },
];
const ROWS = 'aside nav ul :is(a, button)';
const COLUMN = 'aside > div.sticky';
const BACK_TO_TOP = 'aside button[aria-label="Back to top"]';

// The rows that show whole: inside the window and inside every box that clips them.
const rowsShown = (page: Page, rows: string) => page.evaluate((rows) => {
  const clip = (el: Element) => {
    let top = 0;
    let bottom = window.innerHeight;
    for (let box = el.parentElement; box; box = box.parentElement) {
      if (getComputedStyle(box).overflowY === 'visible') continue;
      const r = box.getBoundingClientRect();
      top = Math.max(top, r.top);
      bottom = Math.min(bottom, r.bottom);
    }
    return { top, bottom };
  };
  return [...document.querySelectorAll(rows)].filter((el) => {
    const r = el.getBoundingClientRect();
    const { top, bottom } = clip(el);
    return r.height > 0 && r.top >= top - 0.5 && r.bottom <= bottom + 0.5;
  }).length;
}, rows);
const shows = (page: Page, selector: string) => page.evaluate((selector) => {
  const el = document.querySelector(selector)!;
  const r = el.getBoundingClientRect();
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (getComputedStyle(box).overflowY === 'visible') continue;
    const b = box.getBoundingClientRect();
    if (r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5) return false;
  }
  return r.top >= 0 && r.bottom <= window.innerHeight;
}, selector);
const overflowY = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => getComputedStyle(el).overflowY);

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test.describe('a window under 27rem tall', () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  for (const { what, path } of PAGES) {
    test(`shows the Contents list, its last entry and Back to top on ${what}`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator(ROWS).last()).toBeAttached();
      expect(await rowsShown(page, ROWS), 'rows showing whole').toBeGreaterThanOrEqual(3);

      // Focus on the last entry, as Tab brings it there, scrolls the column to show it.
      await page.locator(ROWS).last().focus();
      await expect.poll(() => shows(page, `${ROWS}:focus`)).toBe(true);

      // Back to top shows once the page has scrolled, below the list. The column starts back at its
      // top, since Firefox doesn't scroll a focused control that is in view but a pixel.
      await page.evaluate((column) => {
        window.scrollTo(0, 2000);
        document.querySelector(column)!.scrollTop = 0;
      }, COLUMN);
      await expect(page.locator(BACK_TO_TOP)).toHaveCSS('opacity', '1');
      await page.locator(BACK_TO_TOP).focus();
      await expect.poll(() => shows(page, BACK_TO_TOP)).toBe(true);
      expect(await overflowY(page, COLUMN)).toBe('auto');
    });
  }

  test('shows the loading panel\'s list too', async ({ page }) => {
    const held = await holdRoute(page, '**/api/levels/eidos-7');
    await page.goto(PAGES[0].path, { waitUntil: 'commit' });
    await held.seen;
    await expect(page.locator('aside nav li').first()).toBeVisible();
    expect(await rowsShown(page, 'aside nav li'), 'rows showing whole').toBeGreaterThanOrEqual(3);
    expect(await overflowY(page, 'aside > nav')).toBe('auto');
    held.release();
    await expect(page.locator(ROWS).last()).toBeAttached();
  });
});

test.describe('the line at 27rem', () => {
  for (const { height, column } of [{ height: 431, column: 'auto' }, { height: 432, column: 'visible' }]) {
    test(`at ${height}px tall the column ${column === 'auto' ? 'scrolls' : 'stays as it was'}`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height });
      await page.goto(PAGES[0].path);
      await expect(page.locator(ROWS).last()).toBeAttached();
      expect(await overflowY(page, COLUMN)).toBe(column);
      // From 27rem up the panel keeps its cap: the window less 7rem and the 65px navbar.
      const cap = await page.locator('aside nav').first().evaluate((el) => getComputedStyle(el).maxHeight);
      if (column === 'auto') expect(cap).toBe('none');
      else expect(parseFloat(cap)).toBeCloseTo(height - 112 - 65, 2);
    });
  }
});
