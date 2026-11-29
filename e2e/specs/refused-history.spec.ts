import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// Past its limit a browser refuses history calls: Safari throws a SecurityError after 100 in
// 10 seconds, the router's own included. A Contents jump and Back to top rewrite the address
// after they scroll, so a refused rewrite leaves the scroll standing and the address as it was,
// with nothing thrown. The phone drawer jumps in a layout effect, where a throw took the page to
// its error screen.

const LEVEL = '/levels/eidos-7';
const SECTION = 'parking-tower';

const crashPage = (page: Page) => page.getByRole('heading', { name: 'Something went wrong', exact: true });

// Uncaught errors, and the error boundary's console line, from here on.
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && m.text().startsWith('Uncaught error:')) errors.push(m.text());
  });
  return errors;
}

// From here on every replaceState throws as Safari's does past its limit, and is counted.
const refuseHistory = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { refused: number };
  w.refused = 0;
  History.prototype.replaceState = function () {
    w.refused += 1;
    throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError');
  };
});
const refusedCalls = (page: Page) => page.evaluate(() => (window as unknown as { refused: number }).refused);

const sectionTop = (page: Page) => page.evaluate((id) =>
  Math.round(document.getElementById(id)!.getBoundingClientRect().top), SECTION);

test.beforeEach(async ({ context, page }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  await page.goto(LEVEL);
  await expect(page.locator('section[id] article[id]').first()).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a Contents jump lands with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    const contents = page.getByRole('button', { name: 'Open table of contents', exact: true });
    await contents.click();
    // The drawer's copy of the entry: the sidebar's is display:none below lg.
    const entry = page.locator(`a[href="#${SECTION}"]:not(aside a)`);
    await expect(entry).toBeVisible();

    await refuseHistory(page);
    await entry.click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect(crashPage(page)).toHaveCount(0);
    await expect.poll(() => sectionTop(page)).toBe(81);
    await expect(contents).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });

  test('Back to top scrolls up with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    await page.evaluate(() => window.scrollTo(0, 1500));
    const backToTop = page.getByRole('button', { name: 'Back to top', exact: true });
    await expect(backToTop).toBeVisible();

    await refuseHistory(page);
    await backToTop.click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });
});

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a Contents jump lands with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    await refuseHistory(page);
    await page.locator(`aside a[href="#${SECTION}"]`).click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect.poll(() => sectionTop(page)).toBe(97);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });

  test('Back to top scrolls up with its address refused', async ({ page }) => {
    const errors = watchErrors(page);
    await page.evaluate(() => window.scrollTo(0, 1500));
    const backToTop = page.locator('aside button[aria-label="Back to top"]');
    await expect(backToTop).toHaveCSS('opacity', '1');

    await refuseHistory(page);
    await backToTop.click();
    await expect.poll(() => refusedCalls(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(errors).toEqual([]);
  });
});
