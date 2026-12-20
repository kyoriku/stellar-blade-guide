import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { defaultFontSize, navbarBottom } from '../helpers/font';
import { chromeTree } from '../helpers/accessibility';

// The Contents list lights a section once its top reaches its line (useActiveSection), on level,
// type and walkthrough pages: the lower of where a jump lands it, 1rem or 2rem below the navbar,
// and a fifth of the way down the window. It lights the last section to have reached its line,
// nothing above the first, and the last section at the page's end. Below the first section, a
// filter or a sort rebuilds the list under the light, which has to follow: the elements a filter
// brings back are measured, and the light moves to the section at the line. On Eidos 7, NG++
// keeps 3 of the 8 sections: All, NG++, All keeps Flooded Commercial Sector's element and gives
// Memory Tower a new one. A Contents click keeps its entry lit until the page moves.

const LEVEL = '/levels/eidos-7';
const TYPE = '/cosmetics/nano-suits';
const WALKTHROUGH = '/walkthroughs/main-story/eye-of-the-hurricane';
const KEPT = 'flooded-commercial-sector';
const BROUGHT_BACK = 'memory-tower';

const pill = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
// The sidebar's entries under a group: the floating Contents holds hidden copies from lg up.
const ENTRIES = 'aside ul ul a[href^="#"]';
const entry = (page: Page, id: string) => page.locator(`aside ul ul a[href="#${id}"]`);

// The lit entry is the one marked as the current location.
const lit = (page: Page) => page.evaluate((entries) =>
  [...document.querySelectorAll(`${entries}[aria-current="location"]`)]
    .map((a) => a.getAttribute('href')!.slice(1)), ENTRIES);

// An absence can't be polled for, so this gives the hook two frames to light something first.
const expectNothingLit = async (page: Page) => {
  await page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  expect(await lit(page)).toEqual([]);
};

const sections = (page: Page) => page.locator('section[id]:has(article[id])');
const firstSection = async (page: Page) => (await sections(page).first().getAttribute('id'))!;

// Puts an element's top 90px down: past its line in the windows these tests use, which is a fifth of
// the window or, at an md width in a short one, 97px.
const reachLine = (page: Page, selector: string) => page.evaluate((selector) => {
  const el = document.querySelector(selector)!;
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 90);
}, selector);
const toTop = (page: Page) => page.evaluate(() => window.scrollTo(0, 0));
// A section's top at its scroll-anchor line, where a Contents jump lands it.
const landAtAnchorLine = (page: Page, id: string) => page.evaluate((id) => {
  const el = document.getElementById(id)!;
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - parseFloat(getComputedStyle(el).scrollMarginTop) - parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop));
}, id);
// The scroll-anchor line an element's top sits on, within the pixel a browser rounds or floors a
// jump's scroll to; NaN while it sits elsewhere.
const landedAt = (page: Page, id: string) => page.evaluate((id) => {
  const el = document.getElementById(id)!;
  const line = parseFloat(getComputedStyle(el).scrollMarginTop) + parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
  return Math.abs(el.getBoundingClientRect().top - line) < 1 ? line : NaN;
}, id);
// The line an element lights at, from the window's top: the lower of where a jump lands it (the
// navbar's bottom plus its scroll margin) and a fifth of the window.
const lineFor = (page: Page, id: string) => page.evaluate((id) => {
  const el = document.getElementById(id)!;
  const bar = document.querySelector('nav')!.getBoundingClientRect().bottom;
  return Math.max(bar + parseFloat(getComputedStyle(el).scrollMarginTop), document.documentElement.clientHeight / 5);
}, id);

test.describe('scroll-spy', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a level page lights a section the cycle filter brought back', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();

    await pill(page, 'NG++').click();
    await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(0);
    await expect(page.locator(`section#${KEPT} article[id]`).first()).toBeVisible();
    await pill(page, 'All').click();
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();

    // A section whose element stayed lights up either way, so the line and the clicks work.
    await entry(page, KEPT).click();
    await expect.poll(() => lit(page)).toEqual([KEPT]);

    // The scroll to the next section moves the light only if its new element is observed.
    await entry(page, BROUGHT_BACK).click();
    await expect.poll(() => lit(page)).toEqual([BROUGHT_BACK]);
  });

  test('the top of a level page lights nothing after a load, a scroll back up or a filter change', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(sections(page).first()).toBeVisible();
    await expectNothingLit(page);

    await pill(page, 'NG++').click();
    await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(0);
    await expectNothingLit(page);

    // Into the first NG++ section, then back up to the filters.
    await reachLine(page, `#${KEPT}`);
    await expect.poll(() => lit(page)).toEqual([KEPT]);
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);

    await pill(page, 'All').click();
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();
    await expectNothingLit(page);
  });

  test('a level page lights the section at the line after a filter change mid-list', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(sections(page).first()).toBeVisible();
    await reachLine(page, '#parking-tower');
    await expect.poll(() => lit(page)).toEqual(['parking-tower']);

    // A press on a pill already on screen: dispatched, so nothing scrolls to it first.
    await pill(page, 'NG++').dispatchEvent('click');
    await expect(page.locator('section#parking-tower')).toHaveCount(0);

    // The last section whose top has reached its line, or the last section at the page's end (the
    // shorter page scrolls back to its end).
    const atBand = () => page.evaluate(() => {
      const root = document.documentElement;
      const bar = document.querySelector('nav')!.getBoundingClientRect().bottom;
      const shown = [...document.querySelectorAll('section[id]')].filter((el) => el.getBoundingClientRect().height > 0);
      if (window.scrollY + root.clientHeight >= root.scrollHeight - 1) return shown.at(-1)?.id;
      const reached = shown.filter((el) => el.getBoundingClientRect().top
        <= Math.max(bar + parseFloat(getComputedStyle(el).scrollMarginTop), root.clientHeight / 5) + 1);
      return reached.at(-1)?.id;
    });
    await expect.poll(async () => {
      const [now, expected] = [await lit(page), await atBand()];
      return now.length === 1 && now[0] === expected ? 'matches' : `${now} vs ${expected}`;
    }).toBe('matches');
  });

  test('the top of a type page lights nothing either', async ({ page }) => {
    await page.goto(TYPE);
    await expect(sections(page).first()).toBeVisible();
    const allFirst = await firstSection(page);

    await pill(page, 'DLC').click();
    await expect.poll(() => firstSection(page)).not.toBe(allFirst);
    await expectNothingLit(page);
    const dlcFirst = await firstSection(page);
    await reachLine(page, `#${dlcFirst}`);
    await expect.poll(() => lit(page)).toEqual([dlcFirst]);
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);

    await pill(page, 'All').click();
    await expect.poll(() => firstSection(page)).toBe(allFirst);
    await expectNothingLit(page);
  });

  test('A–Z lights nothing above its list and the card at the line inside it', async ({ page }) => {
    await page.goto(TYPE);
    await expect(sections(page).first()).toBeVisible();
    await pill(page, 'A–Z').click();
    await expect(pill(page, 'A–Z')).toHaveAttribute('aria-pressed', 'true');
    await expectNothingLit(page);

    const third = (await page.locator(ENTRIES).nth(2).getAttribute('href'))!.slice(1);
    await reachLine(page, `article[id="${third}"]`);
    await expect.poll(() => lit(page)).toEqual([third]);
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);
  });

  test('the top of a walkthrough page lights nothing either', async ({ page }) => {
    await page.goto(WALKTHROUGH);
    const second = page.locator(ENTRIES).nth(1);
    await expect(second).toBeVisible();
    await expectNothingLit(page);

    const id = (await second.getAttribute('href'))!.slice(1);
    await second.click();
    await expect.poll(() => lit(page)).toEqual([id]);
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);
  });

  // The landing line follows the navbar, whose height follows the reader's default font size, and
  // the scroll margin, in rem: at 24px and an md width a jump lands a section 145px down, below a
  // fifth of a 600px window. A line still at 97px would light the section above until its last
  // pixels went behind the bar.
  test('with a larger default font, a section is lit where a jump lands it below the taller navbar', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await defaultFontSize(page, 24);
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    expect(await navbarBottom(page), 'the navbar follows the font').toBeCloseTo(97, 0);
    const [above, below] = await page.evaluate(() =>
      [...document.querySelectorAll('section[id]:has(article[id])')].slice(2, 4).map((el) => el.id));

    await landAtAnchorLine(page, below);
    expect(await landedAt(page, below)).toBe(145);
    await expect.poll(() => lit(page)).toEqual([below]);
    // Two pixels short of the line, the section above is lit again.
    await page.evaluate(() => window.scrollBy(0, -2));
    await expect.poll(() => lit(page)).toEqual([above]);
  });

  // The Contents navigations in Chrome's own tree, which leaves out what is inert.
  const contentsLandmarks = async (page: Page) =>
    (await chromeTree(page)).filter((node) => node.role === 'navigation' && node.name === 'Contents').length;

  // A landmark's heading level, whichever Contents shows: not an h4 ahead of the page's h1. And the
  // landmark takes its name from that heading: "Contents, navigation".
  test('every Contents panel heads its list with an h2 and is named by it, the loading one included', async ({ page }) => {
    const heading = page.getByRole('heading', { name: 'Contents', exact: true });
    const panel = page.getByRole('navigation', { name: 'Contents', exact: true });
    const level = await holdRoute(page, '**/api/levels/eidos-7');
    await page.goto(LEVEL);
    await level.seen;
    // The sidebar's skeleton: nothing else can show while the level is held.
    await expect(heading).toBeVisible();
    await expect(heading).toHaveJSProperty('tagName', 'H2');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading')).toHaveText('Contents');
    await expect.poll(() => contentsLandmarks(page)).toBe(1);
    level.release();
    await expect(sections(page).first()).toBeVisible();
    await expect(heading).toHaveJSProperty('tagName', 'H2');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('link').first()).toBeVisible();
    await expect.poll(() => contentsLandmarks(page)).toBe(1);
    await page.setViewportSize({ width: 390, height: 844 });
    // The closed drawer is inert, which takes it out of Chrome's tree: no Contents landmark until it opens.
    await expect.poll(() => contentsLandmarks(page)).toBe(0);
    await page.getByRole('button', { name: 'Open table of contents' }).click();
    await expect(heading).toBeVisible();
    await expect(heading).toHaveJSProperty('tagName', 'H2');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Close table of contents' })).toBeVisible();
    await expect.poll(() => contentsLandmarks(page)).toBe(1);
  });

  test("the phone's floating Contents marks the lit section too", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(LEVEL);
    await expect(sections(page).first()).toBeVisible();
    await reachLine(page, '#parking-tower');

    await page.getByRole('button', { name: 'Open table of contents' }).click();
    // The sidebar's copy is hidden below lg.
    const current = page.locator('a[aria-current="location"]').filter({ visible: true });
    await expect(current).toHaveCount(1);
    await expect(current).toHaveAttribute('href', '#parking-tower');
  });
});

// A jump lands a section 1rem below the navbar, or 2rem from md (scroll-anchor): 81 or 97px at the
// default font size. Below about 485px a fifth of the window ends above the md landing, so there a
// section is lit where a jump lands it instead.
test.describe('a window too short for a fifth', () => {
  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  // A phone held sideways is an md width, where a jump lands 97px down; below md one lands at 81.
  for (const { width, height, line } of [{ width: 844, height: 390, line: 97 }, { width: 667, height: 375, line: 81 }]) {
    test(`at ${width}x${height} a section landed at its anchor line is lit, and the one above once it shows`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(LEVEL);
      await expect(sections(page).nth(3)).toBeVisible();
      await expectNothingLit(page);

      await landAtAnchorLine(page, 'abandoned-station');
      expect(await landedAt(page, 'abandoned-station')).toBe(line);
      await expect.poll(() => lit(page)).toEqual(['abandoned-station']);
      await page.evaluate(() => window.scrollBy(0, -100));
      await expect.poll(() => lit(page)).toEqual(['parking-tower']);
    });
  }

  // A fifth of 450px ends at 90.
  test('a Contents jump in a 450px window lights the section it lands 97px down', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 450 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(2)).toBeVisible();
    const [above, landed] = await page.evaluate(() =>
      [...document.querySelectorAll('section[id]:has(article[id])')].slice(1, 3).map((el) => el.id));

    await entry(page, landed).click();
    await expect.poll(() => landedAt(page, landed)).toBe(97);
    await expect.poll(() => lit(page)).toEqual([landed]);
    // A scroll back up still hands the light to the section above.
    await page.evaluate(() => window.scrollBy(0, -100));
    await expect.poll(() => lit(page)).toEqual([above]);
  });

  test('a walkthrough section opened from the floating Contents on a phone held sideways is lit', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(WALKTHROUGH);
    await expect(page.locator('section > .walkthrough-content[id]').nth(3)).toBeVisible();
    await expectNothingLit(page);

    await page.getByRole('button', { name: 'Open table of contents' }).click();
    await page.getByRole('navigation', { name: 'Contents', exact: true }).locator('a[href="#water-gate"]').click();
    await expect.poll(() => landedAt(page, 'water-gate')).toBe(97);
    await expect.poll(() => lit(page)).toEqual(['water-gate']);
  });

  test('a window made shorter after the page loaded lights the section a jump lands', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await expectNothingLit(page);
    await page.setViewportSize({ width: 844, height: 330 });
    await landAtAnchorLine(page, 'abandoned-station');
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);
  });

  test('a phone turned onto its side lights at the landing line, and turned back at a fifth again', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await landAtAnchorLine(page, 'abandoned-station');
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);

    await page.setViewportSize({ width: 390, height: 844 });
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);
    // Parking Tower's top 40px below a fifth: only Silent Street, above it, has reached its line.
    await page.evaluate(() => {
      const el = document.getElementById('parking-tower')!;
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - (document.documentElement.clientHeight * 0.2 + 40));
    });
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
  });

  // Turned short, the line moves from a fifth up to the landing line, between the two sections.
  test('a window turned short with its line between two sections lights the one above', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    const [above, below] = await page.evaluate(() =>
      [...document.querySelectorAll('section[id]:has(article[id])')].slice(2, 4).map((el) => el.id));
    await page.evaluate((id) => {
      const el = document.getElementById(id)!;
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 120);
    }, below);
    await expect.poll(() => lit(page)).toEqual([below]);
    const [aboveEnds, belowStarts] = await page.evaluate(({ above, below }) => [
      document.getElementById(above)!.getBoundingClientRect().bottom,
      document.getElementById(below)!.getBoundingClientRect().top,
    ], { above, below });
    expect(aboveEnds, 'the section above ends above the landing line').toBeLessThanOrEqual(97);
    expect(belowStarts, 'the section below starts past it').toBeGreaterThan(98);

    await page.setViewportSize({ width: 1280, height: 390 });
    await expect.poll(() => lit(page)).toEqual([above]);
  });
});

// Sections are 3rem apart. A line resting in the gap after a section keeps that section lit, going
// down or coming back up, until the next one's top reaches it; a Back, or a scroll past whole
// sections in one frame, lights the section above the gap too.
test.describe('a line resting in the gap between two sections', () => {
  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  const scrollTo = (page: Page, y: number) => page.evaluate((y) => window.scrollTo(0, y), y);
  // An absence can't be polled for: two frames and a task for the hook to light something first.
  const settle = (page: Page) => page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  // The scroll that rests the line 8px below an element's bottom, short of the next one.
  const gapAfter = async (page: Page, id: string) => {
    const line = await lineFor(page, id);
    return page.evaluate(({ id, line }) =>
      Math.round(document.getElementById(id)!.getBoundingClientRect().bottom + window.scrollY - (line - 8)), { id, line });
  };
  // Comes to rest in the gap from inside the section above it, as a scroll down does.
  const restInGapAfter = async (page: Page, id: string) => {
    const rest = await gapAfter(page, id);
    await scrollTo(page, rest - 40);
    await expect.poll(() => lit(page)).toEqual([id]);
    await scrollTo(page, rest);
    await settle(page);
    expect(await lit(page)).toEqual([id]);
    return rest;
  };
  // Back restores the place, within the pixel a browser rounds it to.
  const backTo = async (page: Page, rest: number) => {
    await page.goBack();
    await expect.poll(() => page.evaluate((rest) => Math.abs(window.scrollY - rest) < 1, rest),
      { message: `Back to ${rest}` }).toBe(true);
  };
  const neighbours = (page: Page, from: number) => page.evaluate((from) =>
    [...document.querySelectorAll('section[id]:has(article[id])')].slice(from, from + 2).map((el) => el.id), from);

  for (const height of [390, 590]) {
    test(`at 1280x${height}, Back from a link far down to a place in a gap lights the section above it`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height });
      await page.goto(TYPE);
      await expect(sections(page).nth(2)).toBeVisible();
      const [above] = await neighbours(page, 1);
      const rest = await restInGapAfter(page, above);

      // A link in a card's text to a card on this page, at least 3000px further down.
      const target = await page.evaluate(({ path, beyond }) => {
        for (const a of document.querySelectorAll<HTMLAnchorElement>(`main a[href^="${path}#"]`)) {
          const card = document.getElementById(decodeURIComponent(a.hash.slice(1)));
          if (card && card.getBoundingClientRect().top + window.scrollY > beyond) {
            return { href: a.getAttribute('href')!, section: card.closest('section[id]')!.id };
          }
        }
        return null;
      }, { path: TYPE, beyond: rest + 3000 });
      expect(target, 'a link to a card further down this page').not.toBeNull();
      // The DOM's click, since Playwright's would scroll the link into view first and move the place.
      await page.locator(`main a[href="${target!.href}"]`).first().evaluate((a) => (a as HTMLElement).click());
      await expect.poll(() => lit(page)).toEqual([target!.section]);

      await backTo(page, rest);
      await expect.poll(() => lit(page)).toEqual([above]);
    });

    // Eidos 7's text links no section of its own page, and a typed fragment adds an entry as a link does.
    test(`at 1280x${height}, Back from a fragment far down to a place in a gap lights the section above it`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height });
      await page.goto(LEVEL);
      await expect(sections(page).nth(4)).toBeVisible();
      const rest = await restInGapAfter(page, 'parking-tower');

      await page.evaluate(() => { location.hash = 'memory-tower'; });
      await expect.poll(() => lit(page)).toEqual(['memory-tower']);
      await backTo(page, rest);
      await expect.poll(() => lit(page)).toEqual(['parking-tower']);
    });

    test(`at 1280x${height}, a scroll through a gap keeps the section above lit until the one below reaches the line, both ways`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height });
      await page.goto(LEVEL);
      await expect(sections(page).nth(3)).toBeVisible();
      const [above, below] = ['parking-tower', 'abandoned-station'];
      await restInGapAfter(page, above);
      const line = await lineFor(page, below);
      // From the line 16px inside the section above to 16px inside the one below, 4px a step, and
      // back. The light is checked where the section below's top sits more than a pixel from it.
      const [first, last] = await page.evaluate(({ above, below, line }) => [
        document.getElementById(above)!.getBoundingClientRect().bottom - (line + 16),
        document.getElementById(below)!.getBoundingClientRect().top - (line - 16),
      ].map((d) => Math.round(d + window.scrollY)), { above, below, line });
      const ys: number[] = [];
      for (let y = first; y <= last; y += 4) ys.push(y);
      for (const [label, steps] of [['down', ys], ['up', [...ys].reverse()]] as const) {
        for (const y of steps) {
          await scrollTo(page, y);
          await settle(page);
          const belowTop = await page.evaluate((b) => document.getElementById(b)!.getBoundingClientRect().top, below);
          if (Math.abs(belowTop - line) < 1) continue;
          // Both ways the light is on the section below once its top has reached the line.
          await expect.poll(() => lit(page), `${label} at ${y}`).toEqual([belowTop < line ? below : above]);
        }
      }
    });
  }

  // Forward, like Back, can carry the line from a section to a gap far from the light.
  test('at 1280x390, Forward from a section to a place in a gap lights the section above it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 390 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(4)).toBeVisible();
    await reachLine(page, '#silent-street');
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
    await page.evaluate(() => { location.hash = 'memory-tower'; });
    await expect.poll(() => lit(page)).toEqual(['memory-tower']);
    const rest = await restInGapAfter(page, 'parking-tower');

    await page.goBack();
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
    await page.goForward();
    await expect.poll(() => page.evaluate((rest) => Math.abs(window.scrollY - rest) < 1, rest),
      { message: `Forward to ${rest}` }).toBe(true);
    await expect.poll(() => lit(page)).toEqual(['parking-tower']);
  });

  // The objectives are measured but have no Contents entry: in the gap after the last one, it is lit,
  // so no entry is.
  test("at 1280x390, Back into the gap after a walkthrough's objectives leaves no section lit", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 390 });
    await page.goto(WALKTHROUGH);
    await expect(page.locator('.walkthrough-content[id^="objective-"]').last()).toBeVisible();
    const last = (await page.locator('.walkthrough-content[id^="objective-"]').last().getAttribute('id'))!;
    const rest = await gapAfter(page, last);
    await scrollTo(page, rest);
    await settle(page);
    await expectNothingLit(page);

    const far = (await page.locator('section > .walkthrough-content[id]').nth(8).getAttribute('id'))!;
    await page.evaluate((far) => { location.hash = far; }, far);
    await expect.poll(() => lit(page)).toEqual([far]);
    await backTo(page, rest);
    await settle(page);
    await expectNothingLit(page);
  });

  test('one scroll from the first section into a gap far below lights the section above the gap', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 390 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(5)).toBeVisible();
    await reachLine(page, '#silent-street');
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
    await scrollTo(page, await gapAfter(page, 'memory-tower'));
    await expect.poll(() => lit(page)).toEqual(['memory-tower']);
  });

  // As End does, or a link to a comment.
  test('one scroll from the first section to the end of the page lights the last section', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 390 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(5)).toBeVisible();
    await reachLine(page, '#silent-street');
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
    const last = (await sections(page).last().getAttribute('id'))!;
    await scrollTo(page, await page.evaluate(() => document.documentElement.scrollHeight));
    await expect.poll(() => lit(page)).toEqual([last]);
  });

  // As a scrollbar drag can, between two frames.
  test('a scroll that passes a whole section in one frame lights it, above the gap the line lands in', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 590 });
    await page.goto(TYPE);
    await expect(sections(page).nth(3)).toBeVisible();
    const [from, passed] = await neighbours(page, 1);
    await reachLine(page, `#${from}`);
    await expect.poll(() => lit(page)).toEqual([from]);
    await scrollTo(page, await gapAfter(page, passed));
    await expect.poll(() => lit(page)).toEqual([passed]);
  });
});


// Back to top from the page's end lights nothing: at the top no section has reached its line. Every
// thread is answered with fifteen long comments, so the end leaves the last section behind the
// navbar on each page at both sizes, as no type page's own end does at 1280x900.
const THREAD = 2147000800;
const stubLongThread = (page: Page) => page.route(/\/api\/comments\/(walkthrough|level|collectible)\/\d+$/, (route) => {
  const [type, id] = new URL(route.request().url()).pathname.split('/').slice(-2);
  const at = new Date().toISOString();
  return route.fulfill({ json: Array.from({ length: 15 }, (_, i) => ({
    id: THREAD + i, content_type: type, content_id: Number(id), parent_id: null,
    body: `E2E comment ${i}: ${'a few words of a comment '.repeat(12)}`, is_deleted: false,
    created_at: at, updated_at: at,
    user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [],
  })) });
});

for (const { name, width, height, button } of [
  { name: 'the desktop Back to top', width: 1280, height: 900, button: 'aside button[aria-label="Back to top"]' },
  { name: "the phone's Back to top", width: 390, height: 844, button: 'button.fixed[aria-label="Back to top"]' },
]) {
  test.describe(`${name} from the page's end`, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 1024 });

    test.beforeEach(async ({ context }) => {
      await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    });

    for (const { what, path, last } of [
      { what: 'a level page', path: LEVEL, last: 'section[id]:has(article[id])' },
      { what: 'a type page', path: TYPE, last: 'section[id]:has(article[id])' },
      { what: 'a walkthrough page', path: WALKTHROUGH, last: 'section > .walkthrough-content[id]' },
    ]) {
      test(`lights nothing on ${what}`, async ({ page }) => {
        await stubLongThread(page);
        await page.goto(path);
        await expect(page.locator(`[id="comment-${THREAD + 14}"]`)).toBeAttached();
        const id = (await page.locator(last).last().getAttribute('id'))!;
        await reachLine(page, `[id="${id}"]`);
        await expect.poll(() => lit(page)).toEqual([id]);

        // The last section stays lit at the end, so a clear can't pass for nothing ever lit.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.evaluate(() => new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
        expect(await lit(page), 'lit at the end').toEqual([id]);
        expect(await page.evaluate((id) => document.getElementById(id)!.getBoundingClientRect().bottom, id),
          'the last section ends behind the navbar').toBeLessThan(await navbarBottom(page));

        const backToTop = page.locator(button);
        await expect(backToTop).toHaveCSS('opacity', '1');
        await backToTop.click();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        await expectNothingLit(page);
      });
    }
  });
}

// A Contents click keeps its entry lit until the page moves, even where the page's end stops the
// jump short of its line and would otherwise light the last section. That happens only where the
// sections after the entry fit in the window, so each page here ends on the shortest sections of
// its kind, in a window tall enough for them. Each thread is answered empty, so the page's end is
// the same on every run. A level page's last sections grow as its texts are rewritten, so its
// window is measured from the page (windowShortOfLine) rather than fixed.
test.describe('a Contents click', () => {
  test.beforeEach(async ({ page, context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.route(/\/api\/comments\/(walkthrough|level|collectible)\/\d+$/, (route) => route.fulfill({ json: [] }));
  });

  // An absence can't be polled for: two frames and a task for the hook to light something first.
  const settle = (page: Page) => page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  const atEnd = (page: Page) => page.evaluate(() =>
    window.scrollY + document.documentElement.clientHeight >= document.documentElement.scrollHeight - 1);
  const toEnd = (page: Page) => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  // The last element with an entry, short of the last, that the page's end stops short of its line.
  const shortOfItsLine = (page: Page, selector: string) => page.evaluate(({ selector, entries }) => {
    const root = document.documentElement;
    const end = root.scrollHeight - root.clientHeight;
    const padding = parseFloat(getComputedStyle(root).scrollPaddingTop);
    const linked = new Set([...document.querySelectorAll(entries)].map((a) => a.getAttribute('href')!.slice(1)));
    const all = [...document.querySelectorAll(selector)].filter((el) => linked.has(el.id));
    return all.slice(0, -1).filter((el) => el.getBoundingClientRect().top + window.scrollY - padding
      - parseFloat(getComputedStyle(el).scrollMarginTop) > end + 1).at(-1)?.id ?? null;
  }, { selector, entries: ENTRIES });
  // The window in which the page's end stops SHORT_BY px short of the line of the second-to-last
  // element with an entry, capped at MAX_WINDOW: past the cap the page's end reaches every line,
  // and the precondition below fails.
  const SHORT_BY = 100;
  const MAX_WINDOW = 8000;
  const windowShortOfLine = (page: Page, selector: string) => page.evaluate(({ selector, entries, shortBy, max }) => {
    const root = document.documentElement;
    const padding = parseFloat(getComputedStyle(root).scrollPaddingTop);
    const linked = new Set([...document.querySelectorAll(entries)].map((a) => a.getAttribute('href')!.slice(1)));
    const el = [...document.querySelectorAll(selector)].filter((e) => linked.has(e.id)).at(-2)!;
    const line = el.getBoundingClientRect().top + window.scrollY - padding - parseFloat(getComputedStyle(el).scrollMarginTop);
    return Math.min(max, Math.ceil(root.scrollHeight - line + shortBy));
  }, { selector, entries: ENTRIES, shortBy: SHORT_BY, max: MAX_WINDOW });

  const SECTIONS = 'section[id]:has(article[id])';
  // A type page lists a level's sections only while one of them is lit, so that test starts at the
  // page's end, in the last level, where the click moves nothing.
  for (const { what, path, selector, height, fromEnd } of [
    { what: 'a level page', path: '/levels/altess-levoire', selector: SECTIONS, height: null, fromEnd: false },
    { what: 'a type page', path: '/collectibles/passcodes', selector: SECTIONS, height: 2000, fromEnd: true },
    { what: 'a walkthrough page', path: '/walkthroughs/fishing/all-fish', selector: 'section > .walkthrough-content[id]', height: 1700, fromEnd: false },
  ]) {
    test(`on ${what}, an entry the page's end stops short stays lit until the page moves`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: height ?? 2000 });
      await page.goto(path);
      await expect(page.getByText('No comments yet')).toBeVisible();
      if (height === null) {
        // Measured, then loaded again in the window the measure gives, as the other pages load in theirs.
        await page.setViewportSize({ width: 1280, height: await windowShortOfLine(page, selector) });
        await page.goto(path);
        await expect(page.getByText('No comments yet')).toBeVisible();
      }
      const last = (await page.locator(selector).last().getAttribute('id'))!;
      if (fromEnd) {
        await toEnd(page);
        await expect.poll(() => lit(page)).toEqual([last]);
      }
      const id = await shortOfItsLine(page, selector);
      expect(id, 'an entry the page stops short of its line').not.toBeNull();

      await entry(page, id!).click();
      await expect.poll(() => atEnd(page)).toBe(true);
      await expect.poll(() => lit(page)).toEqual([id]);
      await settle(page);
      expect(await lit(page), 'still lit at the end').toEqual([id]);

      // Once the page moves, the end lights the last section again: the move shown for a frame, as
      // a reader's scroll is, since a move and its return in one frame never left the jump's place.
      await page.evaluate(() => window.scrollBy(0, -30));
      await settle(page);
      await toEnd(page);
      await expect.poll(() => lit(page)).toEqual([last]);
    });
  }

  test("on a type page, a level's entry lights its first section until the page moves", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 2000 });
    await page.goto('/collectibles/passcodes');
    await expect(page.getByText('No comments yet')).toBeVisible();
    // The last level, which holds more than one section and whose top the page's end stops short.
    const { href, first, last } = await page.evaluate(() => {
      const levels = [...document.querySelectorAll('aside nav a[href^="#"]')].filter((a) => !a.closest('ul ul'));
      const href = levels.at(-1)!.getAttribute('href')!;
      const sections = [...document.querySelectorAll(`[id="${href.slice(1)}"] section[id]`)];
      return { href, first: sections[0].id, last: sections.at(-1)!.id };
    });
    expect(first, 'a level of more than one section').not.toBe(last);
    await page.locator(`aside nav a[href="${href}"]`).click();
    await expect.poll(() => atEnd(page)).toBe(true);
    await expect.poll(() => lit(page)).toEqual([first]);
    await settle(page);
    expect(await lit(page), 'still lit at the end').toEqual([first]);
    await page.evaluate(() => window.scrollBy(0, -30));
    await settle(page);
    await toEnd(page);
    await expect.poll(() => lit(page)).toEqual([last]);
  });

  test("the phone's floating Contents keeps its entry lit too", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 1750 });
    await page.goto('/walkthroughs/fishing/all-fish');
    await expect(page.getByText('No comments yet')).toBeVisible();
    const id = await shortOfItsLine(page, 'section > .walkthrough-content[id]');
    expect(id, 'an entry the page stops short of its line').not.toBeNull();
    await page.getByRole('button', { name: 'Open table of contents' }).click();
    await page.getByRole('navigation', { name: 'Contents', exact: true }).locator(`a[href="#${id}"]`).click();
    await expect.poll(() => atEnd(page)).toBe(true);
    await expect.poll(() => lit(page)).toEqual([id]);
    await settle(page);
    expect(await lit(page), 'still lit at the end').toEqual([id]);
  });
});

// On iOS, pinch zoom measures every element from the visual viewport, so every place reads shifted
// by the zoomed view's offset while the fixed navbar and the page stay where they are. The light
// reads each place against the page's own box, so a shift changes nothing.
test.describe('pinch zoom', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page, context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.addInitScript(() => {
      const w = window as unknown as { __sbShift: number };
      w.__sbShift = 0;
      const measure = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const r = measure.call(this);
        return new DOMRect(r.x, r.y + w.__sbShift, r.width, r.height);
      };
    });
  });

  test('every place read 300px higher lights the same sections', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await landAtAnchorLine(page, 'abandoned-station');
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);

    await page.evaluate(() => { (window as unknown as { __sbShift: number }).__sbShift = -300; });
    // Measured again with every place shifted, as a resize does.
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await page.evaluate(() => window.scrollBy(0, 1));
    await page.evaluate(() => new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
    expect(await lit(page)).toEqual(['abandoned-station']);
    await page.evaluate(() => window.scrollBy(0, -100));
    await expect.poll(() => lit(page)).toEqual(['parking-tower']);
    await page.evaluate(() => window.scrollBy(0, 100));
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);
  });
});
