import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { defaultFontSize, navbarBottom, rem } from '../helpers/font';

// Every in-page jump lands its target at the `scroll-anchor` margin
// (client/src/index.css) below html's scroll padding, the navbar's height: 1rem
// below the navbar on phones, 2rem from md up, so 81px and 97px at the default
// font size. The JS paths (the three detail pages' hash effects and both
// Contents components) go through utils/scrollToElement, which scrolls the
// target into view as a link does. A target that lost the utility, or a path
// that went back to a hardcoded offset, lands elsewhere. The scroll padding
// also brings a control Tab reaches behind the navbar out below it.
//
// Targets are picked from the rendered page rather than named, so a content
// edit cannot break the spec: the middle one of those the page can actually
// scroll to the offset, since a target near the end is clamped by the page
// bottom. Below lg the Contents list is FloatingTOC's drawer; from lg up it
// is the TableOfContents sidebar.

const WIDTHS = [
  { name: 'phone', viewport: { width: 390, height: 844 }, offset: 81 },
  { name: 'desktop', viewport: { width: 1280, height: 800 }, offset: 97 },
];

const LEVEL = '/levels/great-desert';
const TYPE = '/collectibles/documents';
const WALKTHROUGH = '/walkthroughs/main-story/eye-of-the-hurricane';

// The loading skeletons carry section ids too, but never a card id, so
// requiring one also waits for the data.
const LOCATION = 'section[id]:has(article[id])';
const LATER_CARD = 'section[id] article[id]:not(:first-child)';
const TYPE_LEVEL = 'div[id]:has(> section[id] article[id])';
const STEP = 'section > div.walkthrough-content[id]';

// `linked` keeps only targets the Contents list links to (an untitled
// walkthrough section has no entry).
async function pickTarget(page: Page, selector: string, offset: number, linked = false): Promise<string> {
  await page.locator(selector).first().waitFor();
  const id = await page.evaluate(({ selector, offset, linked }) => {
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const hrefs = new Set([...document.links].map((a) => a.getAttribute('href')));
    const reachable = [...document.querySelectorAll(selector)].filter((el) => {
      const landing = el.getBoundingClientRect().top + window.scrollY - offset;
      return el.id && (!linked || hrefs.has(`#${el.id}`)) && landing > 0 && landing < maxScroll;
    });
    return reachable[Math.floor(reachable.length / 2)]?.id ?? null;
  }, { selector, offset, linked });
  expect(id, `no ${selector} on the page can be scrolled to ${offset}px`).not.toBeNull();
  return id!;
}

// Retried until the jump has happened: a hash effect runs once the page's data
// arrives, and FloatingTOC jumps only after its drawer has closed.
async function expectLandsAt(page: Page, id: string, offset: number) {
  await expect(async () => {
    const top = await page.evaluate((id) => document.getElementById(id)!.getBoundingClientRect().top, id);
    expect(top, `#${id} top edge`).toBeGreaterThanOrEqual(offset - 1);
    expect(top, `#${id} top edge`).toBeLessThanOrEqual(offset + 1);
  }).toPass({ timeout: 10_000 });
}

// Picks on a plain load, then loads again with the hash from about:blank: a
// goto that changes only the fragment would be a same-document navigation,
// not the cold load the hash effect handles.
async function hashLoad(page: Page, path: string, selector: string, offset: number) {
  await page.goto(path);
  const id = await pickTarget(page, selector, offset);
  await page.goto('about:blank');
  await page.goto(`${path}#${encodeURIComponent(id)}`);
  await expectLandsAt(page, id, offset);
}

async function tocClick(page: Page, path: string, selector: string, offset: number) {
  await page.goto(path);
  const id = await pickTarget(page, selector, offset, true);
  const drawer = page.getByRole('button', { name: 'Open table of contents' });
  if (await drawer.isVisible()) await drawer.click();
  await page.locator(`a[href="#${id}"]`).filter({ visible: true }).click();
  await expectLandsAt(page, id, offset);
}

for (const { name, viewport, offset } of WIDTHS) {
  test.describe(`scroll anchor, ${name}`, () => {
    test.use({ viewport });

    test.beforeEach(async ({ context }) => {
      await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    });

    test(`level hash lands a location ${offset}px down`, async ({ page }) => {
      await hashLoad(page, LEVEL, LOCATION, offset);
    });

    test(`level Contents link lands a location ${offset}px down`, async ({ page }) => {
      await tocClick(page, LEVEL, LOCATION, offset);
    });

    // A first card is swapped for its section, so only later cards land
    // themselves.
    test(`type hash lands a card ${offset}px down`, async ({ page }) => {
      await hashLoad(page, TYPE, LATER_CARD, offset);
    });

    test(`type Contents link lands a level ${offset}px down`, async ({ page }) => {
      await tocClick(page, TYPE, TYPE_LEVEL, offset);
    });

    test(`walkthrough hash lands a section ${offset}px down`, async ({ page }) => {
      await hashLoad(page, WALKTHROUGH, STEP, offset);
    });

    test(`walkthrough Contents link lands a section ${offset}px down`, async ({ page }) => {
      await tocClick(page, WALKTHROUGH, STEP, offset);
    });

    // The browser's own scroll to a control Tab reaches leaves it where it is when it shows in the
    // window, even behind the navbar, unless the scroll padding takes the bar out of the window.
    test('Tab to a control behind the navbar brings it out below the bar', async ({ page }) => {
      await page.goto(LEVEL);
      await page.locator(LOCATION).first().waitFor();
      const bar = await navbarBottom(page);
      const target = page.locator(`${LOCATION} article[id] button`).nth(6);
      // The tab stop before it focused without a scroll, then the target's top put 20px behind the bar.
      await target.evaluate((el, bar) => {
        const stops = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')]
          .filter((stop) => stop.tabIndex >= 0 && !stop.closest('[inert]') && stop.getClientRects().length > 0);
        stops[stops.indexOf(el as HTMLElement) - 1].focus({ preventScroll: true });
        window.scrollBy({ top: el.getBoundingClientRect().top - (bar - 20), behavior: 'instant' });
      }, bar);
      // Within a pixel: WebKit scrolls by fractions of one.
      const behind = await target.evaluate((el) => el.getBoundingClientRect().top);
      expect(behind, 'behind the bar').toBeGreaterThan(bar - 21);
      expect(behind, 'behind the bar').toBeLessThan(bar - 19);
      await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
      expect(await target.evaluate((el) => el.getBoundingClientRect().top), 'below the bar').toBeGreaterThanOrEqual(bar - 1);
    });
  });
}

// The navbar is 4rem and a border, so its height follows the reader's default font size, and
// everything that clears it follows the bar: the page starts at its bottom, a jump lands 1rem below
// it (2rem from md), and the sticky Contents panel pins 2rem below it. At 16px the bar is 65px.
for (const size of [20, 12]) {
  for (const { name, viewport } of WIDTHS) {
    test.describe(`scroll anchor at a ${size}px default font, ${name}`, () => {
      test.use({ viewport });

      test.beforeEach(async ({ context, page }) => {
        await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
        await defaultFontSize(page, size);
      });

      test('the page starts at the bottom of the navbar', async ({ page }) => {
        await page.goto(LEVEL);
        await page.locator(LOCATION).first().waitFor();
        const bar = await navbarBottom(page);
        expect(bar, 'the navbar follows the font').toBeCloseTo(size * 4 + 1, 0);
        const start = await page.evaluate(() => {
          // RootLayout's spacer for the fixed navbar, around the page.
          const spacer = document.querySelector('[class*="pt-(--nav-height)"]')!;
          return spacer.getBoundingClientRect().top + parseFloat(getComputedStyle(spacer).paddingTop);
        });
        expect(start, 'where the page starts').toBeCloseTo(bar, 0);
      });

      test('a Contents link lands its section below the navbar', async ({ page }) => {
        await page.goto(LEVEL);
        await page.locator(LOCATION).first().waitFor();
        const offset = await navbarBottom(page) + await rem(page) * (viewport.width >= 768 ? 2 : 1);
        await tocClick(page, LEVEL, LOCATION, offset);
      });

      if (viewport.width >= 1024) {
        test('the Contents panel pins 2rem below the navbar', async ({ page }) => {
          await page.goto(LEVEL);
          await page.locator(LOCATION).first().waitFor();
          const pinned = await navbarBottom(page) + await rem(page) * 2;
          await page.evaluate(() => window.scrollTo(0, 1500));
          const panel = page.locator('div.sticky')
            .filter({ has: page.getByRole('heading', { name: 'Contents', exact: true }) });
          await expect.poll(() => panel.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(pinned, 0);
          expect(await page.evaluate(() => window.scrollY), 'the page scrolled').toBeGreaterThan(1000);
        });
      }
    });
  }
}
