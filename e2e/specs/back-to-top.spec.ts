import { test, expect } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { cardsShow, sectionsShow } from '../helpers/scroll';

// The desktop Back to top (BackToTop) only fades out near the top of the page. Inert keeps
// it out of the tab order while it's hidden; it takes focus once it shows. Pressed, either
// Back to top (the phone's, MobileBackToTop, goes once the page is at the top) gives focus to
// the page's heading, so focus doesn't drop to the page.

const LEVEL = '/levels/eidos-7';

test.describe('the desktop Back to top', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('takes focus only while it shows', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(page.locator('section[id] article[id]').first()).toBeVisible();
    const backToTop = page.locator('aside button[aria-label="Back to top"]');

    await backToTop.focus();
    await expect(backToTop).not.toBeFocused();

    await page.evaluate(() => window.scrollTo(0, 1500));
    await expect(backToTop).toHaveCSS('opacity', '1');
    await backToTop.focus();
    await expect(backToTop).toBeFocused();

    // Pressed, it hides again and gives focus to the heading; Tab carries on into the page.
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'All', exact: true })).toBeFocused();
  });
});

const PAGES = [
  { what: 'a level page', url: LEVEL, shows: cardsShow },
  { what: 'a type page', url: '/collectibles/documents', shows: cardsShow },
  { what: 'a walkthrough', url: '/walkthroughs/main-story/eye-of-the-hurricane', shows: sectionsShow },
];

for (const { name, width, button } of [
  { name: 'the desktop Back to top', width: 1280, button: 'aside button[aria-label="Back to top"]' },
  { name: "the phone's Back to top", width: 390, button: 'button.fixed[aria-label="Back to top"]' },
]) {
  test.describe(`${name} gives focus to the heading`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 1024 });

    test.beforeEach(async ({ context }) => {
      await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    });

    for (const { what, url, shows } of PAGES) {
      test(`on ${what}`, async ({ page }) => {
        await page.goto(url);
        await shows(page);
        await page.evaluate(() => window.scrollTo(0, 1500));
        const backToTop = page.locator(button);
        await expect(backToTop).toBeVisible();
        await expect(backToTop).toHaveCSS('opacity', '1');
        await backToTop.click();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        const heading = page.getByRole('heading', { level: 1 });
        await expect(heading).toBeFocused();
        // A landing heading never wears the ring.
        expect(await heading.evaluate(el => {
          const style = getComputedStyle(el);
          return style.outlineStyle === 'none' || style.outlineColor === 'rgba(0, 0, 0, 0)';
        }), 'no ring').toBe(true);
      });
    }
  });
}
