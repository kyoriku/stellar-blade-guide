import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { tapAsSafari } from '../helpers/safari';
import { sectionsShow, tabStartsHere } from '../helpers/scroll';

// Previous and Next keep the walkthrough page mounted. Followed by Enter, the page they open gives
// its heading focus once it shows: with that page still loading, focus dropped to the page with
// the skeleton, and with it cached, stayed on the same link, which then led further on. Followed by
// a tap or a click, they move no focus (on iOS a tap focuses nothing, and a focus moved by one made
// a pinch zoom likelier to kill the tab): a link a click focused gives it up, and the next Tab
// starts where the reader is, which takes the h1 an instant's focus (startTabHere).

const FIRST = '/walkthroughs/main-story/7th-airborne-squad';
const SECOND_API = '**/api/walkthroughs/main-story/scavenger-adam';

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const footerLink = (page: Page, label: 'Next' | 'Previous') =>
  page.getByRole('link', { name: new RegExp(`^${label} `) });
const byEnter = async (link: Locator) => { await link.focus(); await link.press('Enter'); };
const focusOnNothing = (page: Page) => page.evaluate(() => document.activeElement === document.body);
// Counts focus events on the page's h1 from here on. It stays mounted across walkthroughs.
async function countHeadingFocus(page: Page) {
  await heading(page).evaluate(el => {
    const w = window as unknown as { headingFocus?: number };
    if (w.headingFocus === undefined) el.addEventListener('focus', () => { w.headingFocus! += 1; });
    w.headingFocus = 0;
  });
  return () => page.evaluate(() => (window as unknown as { headingFocus: number }).headingFocus);
}

test.describe('Previous and Next', () => {
  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('Next by Enter to a page still loading gives its heading focus once it shows', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    const held = await holdRoute(page, SECOND_API);
    await byEnter(footerLink(page, 'Next'));
    await held.seen;
    held.release();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await expect(heading(page)).toBeFocused();
  });

  test('Next to a cached page, by Enter, gives its heading focus, and Tab carries on from there', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    await footerLink(page, 'Next').click();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await page.goBack();
    await expect(heading(page)).toHaveText('7th Airborne Squad');

    await footerLink(page, 'Next').focus();
    await page.keyboard.press('Enter');
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await expect(heading(page)).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => {
      const active = document.activeElement!;
      const next = [...document.querySelectorAll('a')].find(a => a.textContent?.startsWith('Next'))!;
      const following = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return following(document.querySelector('h1')!, active) && following(active, next);
    }), 'Tab goes on from the heading, not from the footer').toBe(true);
  });

  test('Previous by Enter to a cached page with nothing before it gives its heading focus', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    await footerLink(page, 'Next').click();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await byEnter(footerLink(page, 'Previous'));
    await expect(heading(page)).toHaveText('7th Airborne Squad');
    await expect(heading(page)).toBeFocused();
  });

  test('Next by a click to a page still loading leaves focus on nothing, and Tab starts at the top', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    const held = await holdRoute(page, SECOND_API);
    const next = footerLink(page, 'Next');
    const link = (await next.elementHandle())!;
    await next.click();
    await held.seen;
    // The skeleton, which has no h1 after a link, has taken the page and the link the click focused.
    await expect(heading(page)).toHaveCount(0);
    expect(await link.evaluate(a => a.isConnected), 'the link the click focused is gone').toBe(false);
    held.release();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await sectionsShow(page);
    await expect.poll(() => focusOnNothing(page), 'focus on nothing').toBe(true);
    await tabStartsHere(page);
  });

  test('Next by a click to a cached page gives up the focus the click gave its link', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    await footerLink(page, 'Next').click();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await page.goBack();
    await expect(heading(page)).toHaveText('7th Airborne Squad');
    const next = footerLink(page, 'Next');
    const link = (await next.elementHandle())!;
    await next.click();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    expect(await link.evaluate(a => a.isConnected), 'the same link, now leading further on').toBe(true);
    await expect.poll(() => focusOnNothing(page), 'focus on nothing').toBe(true);
    await tabStartsHere(page);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    for (const [how, press] of [
      ['a tap', (x: Locator) => x.tap()],
      ["Safari's tap", tapAsSafari],
    ] as const) {
      test(`Next by ${how} to a cached page leaves focus on nothing`, async ({ page }) => {
        await page.goto(FIRST);
        await sectionsShow(page);
        await footerLink(page, 'Next').click();
        await expect(heading(page)).toHaveText('Scavenger Adam');
        await page.goBack();
        await expect(heading(page)).toHaveText('7th Airborne Squad');
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        const focuses = await countHeadingFocus(page);
        await press(footerLink(page, 'Next'));
        await expect(heading(page)).toHaveText('Scavenger Adam');
        await expect.poll(() => focusOnNothing(page), 'focus on nothing').toBe(true);
        // Safari's tap leaves the link unfocused, so nothing is given up and the heading takes none.
        if (press === tapAsSafari) expect(await focuses(), 'the heading took no focus').toBe(0);
        else await tabStartsHere(page);
      });
    }
  });
});
