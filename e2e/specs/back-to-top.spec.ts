import { test, expect, type Locator } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { tapAsSafari } from '../helpers/safari';
import { cardsShow, sectionsShow } from '../helpers/scroll';

// The desktop Back to top (BackToTop) only fades out near the top of the page. Inert keeps
// it out of the tab order while it's hidden; it takes focus once it shows. Pressed, the desktop
// one, or the phone's (MobileBackToTop, gone once the page is at the top) by a key, gives focus to
// the page's heading, so focus doesn't drop to the page. A tap on the phone's moves no focus: on
// iOS a tap focuses nothing, and a focus moved by one made a pinch zoom likelier to kill the tab.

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

const PHONE_BUTTON = 'button.fixed[aria-label="Back to top"]';

for (const { name, width, button, press } of [
  { name: 'the desktop Back to top', width: 1280, button: 'aside button[aria-label="Back to top"]', press: (x: Locator) => x.click() },
  { name: "the phone's Back to top, by a key,", width: 390, button: PHONE_BUTTON, press: async (x: Locator) => { await x.focus(); await x.press('Enter'); } },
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
        await press(backToTop);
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

test.describe("the phone's Back to top, by a tap, moves no focus", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  // Chromium's tap focuses the button, which goes at the top; Safari's focuses nothing.
  for (const [how, press] of [
    ['a tap', (x: Locator) => x.tap()],
    ["Safari's tap", tapAsSafari],
  ] as const) {
    for (const { what, url, shows } of PAGES) {
      test(`${how} on ${what}`, async ({ page }) => {
        await page.goto(url);
        await shows(page);
        await page.evaluate(() => window.scrollTo(0, 1500));
        const backToTop = page.locator(PHONE_BUTTON);
        await expect(backToTop).toHaveCSS('opacity', '1');
        const heading = page.getByRole('heading', { level: 1 });
        await heading.evaluate(el => {
          const w = window as unknown as { headingFocus: number };
          w.headingFocus = 0;
          el.addEventListener('focus', () => { w.headingFocus += 1; });
        });
        await press(backToTop);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        await expect(backToTop, 'gone at the top').toHaveCount(0);
        expect(await page.evaluate(() => document.activeElement === document.body), 'focus on nothing').toBe(true);
        expect(await page.evaluate(() => (window as unknown as { headingFocus: number }).headingFocus), 'the heading took no focus').toBe(0);
      });
    }
  }
});
