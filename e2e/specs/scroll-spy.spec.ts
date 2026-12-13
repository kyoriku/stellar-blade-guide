import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { defaultFontSize, navbarBottom } from '../helpers/font';
import { chromeTree } from '../helpers/accessibility';
import { CRASH_TITLE } from '../../client/src/constants/errorCopy';
import { isCaughtCrashLine } from '../helpers/crash';

// The Contents list lights the section in the active band (useActiveSection), on level,
// type and walkthrough pages. Above the first section nothing is lit, after a load, a
// scroll back up or a filter change alike. Below it, a filter or a sort rebuilds the list
// under the light, which has to follow: the elements a filter brings back get observed,
// and a light left with nothing in the band moves to the section at the band. On Eidos 7,
// NG+ keeps 3 of the 8 sections: All, NG+, All keeps Flooded Commercial Sector's element
// and gives Memory Tower a new one.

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

// An absence can't be polled for, so this gives the observer two frames to report first.
const expectNothingLit = async (page: Page) => {
  await page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  expect(await lit(page)).toEqual([]);
};

const sections = (page: Page) => page.locator('section[id]:has(article[id])');
const firstSection = async (page: Page) => (await sections(page).first().getAttribute('id'))!;

// Puts an element's top 90px down: inside the band, which runs from just below the navbar (80px
// at the default font size) to a fifth of the viewport, or to 112px where a fifth is less.
const intoBand = (page: Page, selector: string) => page.evaluate((selector) => {
  const el = document.querySelector(selector)!;
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 90);
}, selector);
const toTop = (page: Page) => page.evaluate(() => window.scrollTo(0, 0));
// A section's top at its scroll-anchor line, where a Contents jump lands it.
const landAtAnchorLine = (page: Page, id: string) => page.evaluate((id) => {
  const el = document.getElementById(id)!;
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(el).scrollMarginTop)));
}, id);
// The scroll-anchor line an element's top sits on, within the pixel a browser rounds or floors a
// jump's scroll to; NaN while it sits elsewhere.
const landedAt = (page: Page, id: string) => page.evaluate((id) => {
  const el = document.getElementById(id)!;
  const line = (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(el).scrollMarginTop));
  return Math.abs(el.getBoundingClientRect().top - line) < 1 ? line : NaN;
}, id);
// A short window's band as the hook prints it: the bottom is the share of the height that ends the
// band at the edge, 2rem below its top.
const shortBand = (height: number, edge = 112, top = 80) =>
  `-${top}px 0px ${(100 * edge) / height - 100}% 0px`;

test.describe('scroll-spy', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a level page lights a section the cycle filter brought back', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();

    await pill(page, 'NG+').click();
    await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(0);
    await expect(page.locator(`section#${KEPT} article[id]`).first()).toBeVisible();
    await pill(page, 'All').click();
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();

    // A section whose element stayed lights up either way, so the band and the clicks work.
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

    await pill(page, 'NG+').click();
    await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(0);
    await expectNothingLit(page);

    // Into the first NG+ section, then back up to the filters.
    await intoBand(page, `#${KEPT}`);
    await expect.poll(() => lit(page)).toEqual([KEPT]);
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);

    await pill(page, 'All').click();
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();
    await expectNothingLit(page);
  });

  test('a level page lights the section at the band after a filter change mid-list', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(sections(page).first()).toBeVisible();
    await intoBand(page, '#parking-tower');
    await expect.poll(() => lit(page)).toEqual(['parking-tower']);

    // A press on a pill already on screen: dispatched, so nothing scrolls to it first.
    await pill(page, 'NG+').dispatchEvent('click');
    await expect(page.locator('section#parking-tower')).toHaveCount(0);

    // The section covering the band, or the last one above it when the band is past the
    // list (the shorter page scrolls back to its end).
    const atBand = () => page.evaluate(() => {
      const lower = window.innerHeight * 0.2;
      const rects = [...document.querySelectorAll('section[id]')]
        .map((el) => ({ id: el.id, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.height > 0);
      const covering = rects.filter(({ r }) => r.top < lower && r.bottom > 80);
      const above = rects.filter(({ r }) => r.top < lower);
      return (covering.at(-1) ?? above.at(-1))?.id;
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
    await intoBand(page, `#${dlcFirst}`);
    await expect.poll(() => lit(page)).toEqual([dlcFirst]);
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);

    await pill(page, 'All').click();
    await expect.poll(() => firstSection(page)).toBe(allFirst);
    await expectNothingLit(page);
  });

  test('A–Z lights nothing above its list and the card at the band inside it', async ({ page }) => {
    await page.goto(TYPE);
    await expect(sections(page).first()).toBeVisible();
    await pill(page, 'A–Z').click();
    await expect(pill(page, 'A–Z')).toHaveAttribute('aria-pressed', 'true');
    await expectNothingLit(page);

    const third = (await page.locator(ENTRIES).nth(2).getAttribute('href'))!.slice(1);
    await intoBand(page, `article[id="${third}"]`);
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

  // The band starts 1rem less a pixel below the navbar, whose height follows the reader's default
  // font size: at 24px the bar ends at 97px and the band at 120. A band still starting at 80 would
  // light the section above while only its last pixels show, behind the bar.
  test('with a larger default font, the band starts below the taller navbar', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1200 });
    await defaultFontSize(page, 24);
    await page.goto(LEVEL);
    await expect(sections(page).first()).toBeVisible();
    const bar = await navbarBottom(page);
    expect(bar, 'the navbar follows the font').toBeCloseTo(97, 0);
    const [above, below] = await page.evaluate(() =>
      [...document.querySelectorAll('section[id]:has(article[id])')].slice(2, 4).map((el) => el.id));
    const endAbove = (at: number) => page.evaluate(({ above, at }) => {
      const el = document.getElementById(above)!;
      window.scrollTo(0, el.getBoundingClientRect().bottom + window.scrollY - at);
    }, { above, at });
    const edges = () => page.evaluate(({ above, below }) => ({
      aboveEnds: document.getElementById(above)!.getBoundingClientRect().bottom,
      belowStarts: document.getElementById(below)!.getBoundingClientRect().top,
      lowerEdge: window.innerHeight * 0.2,
    }), { above, below });

    // The section above ends over the bar, so the band holds only the one below.
    await endAbove(60);
    await expect.poll(() => lit(page)).toEqual([below]);

    // Back up until the section above ends 5px behind the bar, past where a band at 80 starts.
    await endAbove(bar - 5);
    const { aboveEnds, belowStarts, lowerEdge } = await edges();
    expect(aboveEnds, 'the section above ends behind the bar').toBeLessThan(bar);
    expect(aboveEnds, 'and below 80px').toBeGreaterThan(80);
    expect(belowStarts, 'the section below still reaches the band').toBeLessThan(lowerEdge);
    await page.evaluate(() => new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
    expect(await lit(page)).toEqual([below]);

    // Once its last pixels show below the bar, it is lit.
    await endAbove(bar + 30);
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
    await intoBand(page, '#parking-tower');

    await page.getByRole('button', { name: 'Open table of contents' }).click();
    // The sidebar's copy is hidden below lg.
    const current = page.locator('a[aria-current="location"]').filter({ visible: true });
    await expect(current).toHaveCount(1);
    await expect(current).toHaveAttribute('href', '#parking-tower');
  });
});

// A jump lands a section 1rem below the navbar, or 2rem from md (scroll-anchor): 81 or 97px at the
// default font size. A band ending at a fifth of the window missed the md line below about 485px, and
// below 400 ended above its own top: Chromium shrank it to a line at 80, and WebKit and Firefox
// reported nothing after the first batch. Below 560px (35rem) it ends 2rem below its top instead,
// 112px, as a share of the window's height, built again as the window resizes.
test.describe('a window too short for a fifth', () => {
  interface Bands {
    __sbBands: string[];
    __sbBounds: ({ top: number; bottom: number } | undefined)[];
    __sbResize: Set<unknown>;
  }

  test.beforeEach(async ({ page, context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    // The hook's band is the app's only observer, so every construction is recorded as one, with
    // where its band starts and ends at its latest report.
    await page.addInitScript(() => {
      const w = window as unknown as Bands;
      w.__sbBands = [];
      w.__sbBounds = [];
      const Native = window.IntersectionObserver;
      window.IntersectionObserver = class extends Native {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          const at = w.__sbBands.push(options?.rootMargin ?? '') - 1;
          super((entries, observer) => {
            const bounds = entries[0]?.rootBounds;
            if (bounds) w.__sbBounds[at] = { top: bounds.top, bottom: bounds.bottom };
            callback(entries, observer);
          }, options);
        }
      };
    });
  });

  const bands = (page: Page) => page.evaluate(() => (window as unknown as Bands).__sbBands);
  const lastBand = async (page: Page) => (await bands(page)).at(-1);
  // Where the newest observer's band starts and ends, as it last reported.
  const newestBounds = (page: Page) => page.evaluate(() => {
    const w = window as unknown as Bands;
    return w.__sbBounds[w.__sbBands.length - 1];
  });
  // Within a pixel: Chromium ends a share a pixel long at some heights, and WebKit 3e-5px short.
  const expectBandRuns = async (page: Page, top: number, bottom: number) => {
    await expect.poll(async () => {
      const at = await newestBounds(page);
      const there = at && Math.abs(at.top - top) <= 1 && Math.abs(at.bottom - bottom) <= 1;
      return there ? 'there' : `${at?.top}..${at?.bottom}`;
    }, { message: `the band runs from ${top}px to ${bottom}` }).toBe('there');
  };
  // An absence can't be polled for: two frames and a task for a resize to build anything first.
  const settle = (page: Page) => page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  // Every resize listener on the window, from document start.
  const spyOnResizeListeners = (page: Page) => page.addInitScript(() => {
    const w = window as unknown as Bands;
    w.__sbResize = new Set();
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (
      this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (this === window && type === 'resize') w.__sbResize.add(listener);
      add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (
      this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions,
    ) {
      if (this === window && type === 'resize') w.__sbResize.delete(listener);
      remove.call(this, type, listener, options);
    };
  });
  const resizeListeners = (page: Page) => page.evaluate(() => (window as unknown as Bands).__sbResize.size);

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
      expect(await lastBand(page)).toBe(shortBand(height));
      await expectBandRuns(page, 80, 112);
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

  // A walkthrough lights only through the band: a type page's Contents sets the light itself.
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

  // Kept from 390px, the band would end at about 95px in a 330px window, above the 97px landing.
  test('a window made shorter after the page loaded lights the section a jump lands', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await expectNothingLit(page);
    await page.setViewportSize({ width: 844, height: 330 });
    await landAtAnchorLine(page, 'abandoned-station');
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);
    expect(await lastBand(page)).toBe(shortBand(330));
  });

  test('a phone turned onto its side builds the band for it, and turned back a fifth again', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await landAtAnchorLine(page, 'abandoned-station');
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);
    expect(await lastBand(page)).toBe(shortBand(390));

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => lastBand(page)).toBe('-80px 0px -80% 0px');
    await toTop(page);
    await expect.poll(() => lit(page)).toEqual([]);
    // Parking Tower's top 40px below a fifth: only Silent Street, above it, reaches the band. The
    // sideways band, kept, would end at about 242px and hold Parking Tower too.
    await page.evaluate(() => {
      const el = document.getElementById('parking-tower')!;
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - (document.documentElement.clientHeight * 0.2 + 40));
    });
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
  });

  // A short band, 80px to 112, fits in the 3rem between two sections. The observer built for the
  // short window reports every element, so its first batch moves the light to the section above the
  // band, as after a filter.
  test('a window turned short with the band between two sections lights the one above', async ({ page }) => {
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
    expect(aboveEnds, 'the section above ends above the band').toBeLessThanOrEqual(80);
    expect(belowStarts, 'the section below starts past a short band').toBeGreaterThan(112);

    await page.setViewportSize({ width: 1280, height: 390 });
    await expect.poll(() => lit(page)).toEqual([above]);
  });

  // A fifth follows the window by itself, so a tall window builds nothing as it resizes and holds no
  // resize listener for the band, and a filter press builds one band, as every effect run does. A
  // short window builds again for a new height, never for a new width.
  test('a tall window builds nothing on a resize and holds no resize listener; a short one does', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // The widths stay at lg and up, so no other layout changes.
    await spyOnResizeListeners(page);
    const listeners = () => resizeListeners(page);
    const since = async (from: number) => (await bands(page)).slice(from);
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await settle(page);
    const [atLoad, listening] = [(await bands(page)).length, await listeners()];
    expect(new Set(await bands(page))).toEqual(new Set(['-80px 0px -80% 0px']));

    // At 560px, 35rem, a fifth reaches 2rem below the band's top.
    for (const [width, height] of [[1280, 1000], [1100, 1000], [1280, 560], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      await settle(page);
      expect(await since(atLoad), `bands built at ${width}x${height}`).toEqual([]);
      expect(await listeners(), `resize listeners at ${width}x${height}`).toBe(listening);
    }

    // Dispatched, so nothing scrolls to the pills first.
    await pill(page, 'NG+').dispatchEvent('click');
    await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(0);
    await settle(page);
    expect(await since(atLoad), 'bands built for NG+').toEqual(['-80px 0px -80% 0px']);
    await pill(page, 'All').dispatchEvent('click');
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();
    await settle(page);
    expect(await since(atLoad), 'bands built for NG+, then All').toEqual(['-80px 0px -80% 0px', '-80px 0px -80% 0px']);
    expect(await listeners(), 'resize listeners after the presses').toBe(listening);
    const atPresses = (await bands(page)).length;

    await page.setViewportSize({ width: 1280, height: 559 });
    await expect.poll(listeners).toBe(listening + 1);
    await expect.poll(() => since(atPresses)).toEqual([shortBand(559)]);
    // Narrower keeps the band, shorter gets a new one.
    await page.setViewportSize({ width: 1100, height: 559 });
    await settle(page);
    await page.setViewportSize({ width: 1100, height: 420 });
    await expect.poll(() => since(atPresses)).toEqual([shortBand(559), shortBand(420)]);
    expect(await listeners(), 'resize listeners at 1100x420').toBe(listening + 1);

    const back = [shortBand(559), shortBand(420), '-80px 0px -80% 0px'];
    await page.setViewportSize({ width: 1280, height: 560 });
    await expect.poll(() => since(atPresses)).toEqual(back);
    await expect.poll(listeners).toBe(listening);
    for (const [width, height] of [[1280, 800], [1100, 800]]) {
      await page.setViewportSize({ width, height });
      await settle(page);
      expect(await since(atPresses), `bands built at ${width}x${height}`).toEqual(back);
    }
    expect(await listeners()).toBe(listening);
  });

  // Each effect run takes its own resize listener away, the loading skeleton's and every filter
  // press's: one stale listener would build an observer over its own run's elements at each height.
  test('a short window holds one resize listener for the band through filter presses, and none once tall', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await spyOnResizeListeners(page);
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await settle(page);
    const atLoad = await resizeListeners(page);

    for (const name of ['NG+', 'All', 'NG+', 'All']) {
      await pill(page, name).dispatchEvent('click');
      await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(name === 'NG+' ? 0 : 1);
      await settle(page);
      expect(await resizeListeners(page), `resize listeners after ${name}`).toBe(atLoad);
    }
    await page.setViewportSize({ width: 844, height: 900 });
    await expect.poll(() => resizeListeners(page)).toBe(atLoad - 1);
  });

  // Where a window turns short follows the root's font size, as the bar and the band do: below 700px
  // at 20px. A query in rem reads the browser's own 16px, which would put it at 560 and leave this
  // window a fifth.
  test('with a larger default font, a window too short for a fifth ends the band 2rem below its top', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 560 });
    await defaultFontSize(page, 20);
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await expectNothingLit(page);

    await landAtAnchorLine(page, 'abandoned-station');
    expect(await landedAt(page, 'abandoned-station')).toBe(121);
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);
    expect(await lastBand(page)).toBe(shortBand(560, 140, 100));
    await expectBandRuns(page, 100, 140);
  });

  // At 12.5px the band's top measures 62.5px: the edge is 63 + 25 = 88, a fifth of 440px. A query
  // built from the unrounded top, 5 x 87.5 = 437.5, would leave 439px a fifth, ending at 87.8.
  test('at a 12.5px default font, a 439px window ends the band 2rem below its top and a 440px one keeps a fifth', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 440 });
    await defaultFontSize(page, 12.5);
    await spyOnResizeListeners(page);
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await settle(page);
    const listening = await resizeListeners(page);
    expect(await lastBand(page)).toBe('-63px 0px -80% 0px');

    await page.setViewportSize({ width: 1280, height: 439 });
    await expect.poll(() => lastBand(page)).toBe(shortBand(439, 88, 63));
    await expectBandRuns(page, 63, 88);
    expect(await resizeListeners(page), 'resize listeners at 439px').toBe(listening + 1);

    await page.setViewportSize({ width: 1280, height: 440 });
    await expect.poll(() => lastBand(page)).toBe('-63px 0px -80% 0px');
    await expect.poll(() => resizeListeners(page)).toBe(listening);
  });

  // A short band is built only while the query matches, when a resize listener keeps it current.
  // The query keeps its threshold until the next effect run, so after the default font size goes
  // from 16px to 20px on the page, 650px is short at the new size but tall to the query: a band
  // built from that height would have no listener, and would still end about 194px down once the
  // window is 900px tall, where a fifth ends at 180.
  test('a default font size raised on the page leaves no short band behind once the window is tall', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 650 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await expectNothingLit(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '20px'; });

    // Short to the query, built again at the new size: the band runs from 100px to 140.
    await page.setViewportSize({ width: 1280, height: 550 });
    await landAtAnchorLine(page, 'abandoned-station');
    expect(await landedAt(page, 'abandoned-station')).toBe(121);
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);
    expect(await lastBand(page)).toBe(shortBand(550, 140, 100));

    for (const height of [650, 900]) {
      await page.setViewportSize({ width: 1280, height });
      await settle(page);
    }
    expect(await lastBand(page), 'the band at 900px').toBe('-100px 0px -80% 0px');
  });

  // Each build makes the query again for the band it measures. Left at 560px after a rise to 24px,
  // where the threshold is 840, a crossing of 560 would build a fifth ending above the band's new
  // top of 120 below 600px: an inverted band, where WebKit and Firefox light nothing.
  test('a default font size raised to 24px on the page moves the threshold, so 580px stays short', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 550 });
    await spyOnResizeListeners(page);
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await settle(page);
    expect(await lastBand(page)).toBe(shortBand(550));
    const listening = await resizeListeners(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });

    await page.setViewportSize({ width: 1280, height: 540 });
    await expect.poll(() => lastBand(page)).toBe(shortBand(540, 168, 120));
    await page.setViewportSize({ width: 1280, height: 580 });
    await expect.poll(() => lastBand(page)).toBe(shortBand(580, 168, 120));
    await expectBandRuns(page, 120, 168);
    expect(await resizeListeners(page), 'resize listeners at 580px').toBe(listening);
    await landAtAnchorLine(page, 'abandoned-station');
    expect(await landedAt(page, 'abandoned-station')).toBe(145);
    await expect.poll(() => lit(page)).toEqual(['abandoned-station']);

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(() => lastBand(page)).toBe('-120px 0px -80% 0px');
    await expect.poll(() => resizeListeners(page)).toBe(listening - 1);
  });

  // A fall moves the threshold down: from 20px to 16px it goes from 700 to 560, so the resize that
  // finds the new threshold at 660px builds a fifth and lets the resize listener go.
  test('a default font size lowered to 16px on the page moves the threshold, so 660px keeps a fifth', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 650 });
    await defaultFontSize(page, 20);
    await spyOnResizeListeners(page);
    await page.goto(LEVEL);
    await expect(sections(page).nth(3)).toBeVisible();
    await settle(page);
    expect(await lastBand(page)).toBe(shortBand(650, 140, 100));
    const listening = await resizeListeners(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '16px'; });

    await page.setViewportSize({ width: 1280, height: 660 });
    await expect.poll(() => lastBand(page)).toBe('-80px 0px -80% 0px');
    await expect.poll(() => resizeListeners(page)).toBe(listening - 1);
    const builtAt660 = (await bands(page)).length;
    await page.setViewportSize({ width: 1280, height: 670 });
    await settle(page);
    expect((await bands(page)).length, 'observers built after 660px').toBe(builtAt660);

    await page.setViewportSize({ width: 1280, height: 550 });
    await expect.poll(() => lastBand(page)).toBe(shortBand(550));
    await expect.poll(() => resizeListeners(page)).toBe(listening);
  });
});

// Sections are 3rem apart, so a band shorter than that can rest wholly between two: a short window's
// 2rem, or what a fifth leaves in a window under 640px. Scrolled into, the gap keeps the light on the
// section the band left: the one above going down, the one below coming back up. A Back, or a scroll
// past whole sections in one frame, leaves a light from elsewhere, which moves to the section above.
test.describe('a band left in the gap between two sections', () => {
  interface Band {
    __sbBand: [number, number];
  }

  test.beforeEach(async ({ page, context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    // The band as the observer reports it, from 80px down to 112 in a 390px window, to 118 in a 590px one.
    await page.addInitScript(() => {
      const Native = window.IntersectionObserver;
      window.IntersectionObserver = class extends Native {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          super((entries, observer) => {
            const bounds = entries[0]?.rootBounds;
            if (bounds) (window as unknown as Band).__sbBand = [bounds.top, bounds.bottom];
            callback(entries, observer);
          }, options);
        }
      };
    });
  });

  const band = async (page: Page) => {
    await expect.poll(() => page.evaluate(() => Boolean((window as unknown as Band).__sbBand))).toBe(true);
    return page.evaluate(() => (window as unknown as Band).__sbBand);
  };
  const scrollTo = (page: Page, y: number) => page.evaluate((y) => window.scrollTo(0, y), y);
  // An absence can't be polled for: two frames and a task for the observer to report first.
  const settle = (page: Page) => page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  // The scroll that rests the band's top 8px below an element's bottom, short of the next one.
  const gapAfter = async (page: Page, id: string) => {
    const [top] = await band(page);
    return page.evaluate(({ id, top }) =>
      Math.round(document.getElementById(id)!.getBoundingClientRect().bottom + window.scrollY - (top - 8)), { id, top });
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

    test(`at 1280x${height}, a scroll through a gap keeps the section above lit going down, and the one below coming up`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height });
      await page.goto(LEVEL);
      await expect(sections(page).nth(3)).toBeVisible();
      const [above, below] = ['parking-tower', 'abandoned-station'];
      await restInGapAfter(page, above);
      const [top, bottom] = await band(page);
      // From the band 16px inside the section above to 16px inside the one below, 4px a step, and
      // back. The light is checked where neither edge sits within a pixel of the band's.
      const [first, last] = await page.evaluate(({ above, below, top, bottom }) => [
        document.getElementById(above)!.getBoundingClientRect().bottom - (top + 16),
        document.getElementById(below)!.getBoundingClientRect().top - (bottom - 16),
      ].map((d) => Math.round(d + window.scrollY)), { above, below, top, bottom });
      const ys: number[] = [];
      for (let y = first; y <= last; y += 4) ys.push(y);
      for (const [label, steps, lead, trail] of [['down', ys, below, above], ['up', [...ys].reverse(), above, below]] as const) {
        for (const y of steps) {
          await scrollTo(page, y);
          await settle(page);
          const [aboveBottom, belowTop] = await page.evaluate(([a, b]) =>
            [document.getElementById(a)!.getBoundingClientRect().bottom, document.getElementById(b)!.getBoundingClientRect().top], [above, below]);
          if (Math.abs(aboveBottom - top) < 1 || Math.abs(belowTop - bottom) < 1) continue;
          // Going down the light moves once the section below reaches the band, going up once the one
          // above does.
          const reached = label === 'down' ? belowTop <= bottom : aboveBottom >= top;
          await expect.poll(() => lit(page), `${label} at ${y}`).toEqual([reached ? lead : trail]);
        }
      }
    });
  }

  // Forward, like Back, can carry the band from a section to a gap with a light that isn't beside it.
  test('at 1280x390, Forward from a section to a place in a gap lights the section above it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 390 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(4)).toBeVisible();
    await intoBand(page, '#silent-street');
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

  // The objectives are observed but have no Contents entry, and the 49px after the last one is the
  // page's one gap wider than the band: between sections it is 32px, the band's own height.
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
    await intoBand(page, '#silent-street');
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
    await scrollTo(page, await gapAfter(page, 'memory-tower'));
    await expect.poll(() => lit(page)).toEqual(['memory-tower']);
  });

  // As End does, or a link to a comment: past the last section is a gap with nothing below.
  test('one scroll from the first section to the end of the page lights the last section', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 390 });
    await page.goto(LEVEL);
    await expect(sections(page).nth(5)).toBeVisible();
    await intoBand(page, '#silent-street');
    await expect.poll(() => lit(page)).toEqual(['silent-street']);
    const last = (await sections(page).last().getAttribute('id'))!;
    await scrollTo(page, await page.evaluate(() => document.documentElement.scrollHeight));
    const [top] = await band(page);
    expect(await page.locator(`#${last}`).evaluate((el) => el.getBoundingClientRect().bottom),
      'the band past the last section').toBeLessThan(top);
    await expect.poll(() => lit(page)).toEqual([last]);
  });

  // As a scrollbar drag can, between two frames.
  test('a scroll that passes a whole section in one frame lights it, above the gap the band lands in', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 590 });
    await page.goto(TYPE);
    await expect(sections(page).nth(3)).toBeVisible();
    const [from, passed] = await neighbours(page, 1);
    await intoBand(page, `#${from}`);
    await expect.poll(() => lit(page)).toEqual([from]);
    await scrollTo(page, await gapAfter(page, passed));
    await expect.poll(() => lit(page)).toEqual([passed]);
  });
});

// Back to top from the page's end lights nothing: the band there is past every section, so no batch
// fires on the way up and each page clears the light itself. Every thread is answered with fifteen
// long comments, so the end leaves the last section behind the navbar on each page at both sizes,
// as no type page's own end does at 1280x900.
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
        await intoBand(page, `[id="${id}"]`);
        await expect.poll(() => lit(page)).toEqual([id]);

        // The last section stays lit at the end, so a clear can't pass for nothing ever lit.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.evaluate(() => new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
        expect(await lit(page), 'lit at the end').toEqual([id]);
        expect(await page.evaluate((id) => document.getElementById(id)!.getBoundingClientRect().bottom, id),
          'the last section ends behind the navbar, with the band past it').toBeLessThan(await navbarBottom(page));

        const backToTop = page.locator(button);
        await expect(backToTop).toHaveCSS('opacity', '1');
        await backToTop.click();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        await expectNothingLit(page);
      });
    }
  });
}

// On iOS, pinch zoom can report the fixed bar far above the window, and a band built from that, such
// as "--220px 0px -80% 0px", was refused, showing the error screen. The first four tests fake that
// reading once the page has rendered, or while a walkthrough's answer is held, and rebuild the
// observer at sync priority (a press, a data landing, a Forward), whose effects run in the same task,
// as in the report.
test.describe('a navbar measured above the window', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  interface Spy {
    __sbShift: number;
    __sbRefuse: boolean;
    __sbBuilt: { margin: string; shifted: boolean }[];
    __sbReported: string[];
    __sbCrashes: number;
  }
  let crashLines: string[];
  let pageErrors: string[];

  test.beforeEach(async ({ page, context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    crashLines = [];
    pageErrors = [];
    page.on('console', (m) => { if (isCaughtCrashLine(m)) crashLines.push(m.text()); });
    // The hook reports a refusal as an uncaught error, by design.
    page.on('pageerror', (e) => { if (!e.message.includes('rootMargin refused')) pageErrors.push(e.message); });
    await page.addInitScript((crashTitle) => {
      const w = window as unknown as Spy;
      w.__sbShift = 0;
      w.__sbRefuse = false;
      w.__sbBuilt = [];
      w.__sbReported = [];
      w.__sbCrashes = 0;
      const measure = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const r = measure.call(this);
        return w.__sbShift && this === document.querySelector('nav') ? new DOMRect(r.x, r.y + w.__sbShift, r.width, r.height) : r;
      };
      // The hook's band is the app's only observer, so every construction is recorded as one.
      const Native = window.IntersectionObserver;
      window.IntersectionObserver = class extends Native {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          w.__sbBuilt.push({ margin: options?.rootMargin ?? '', shifted: w.__sbShift !== 0 });
          if (w.__sbRefuse) throw new DOMException('rootMargin refused', 'SyntaxError');
          super(callback, options);
        }
      };
      // reportError's event, which window.onerror, Sentry's handler, receives too.
      window.addEventListener('error', (e) => {
        if (e.error instanceof DOMException && e.error.message === 'rootMargin refused') w.__sbReported.push(e.error.message);
      });
      new MutationObserver(() => {
        if ([...document.querySelectorAll('h1')].some((h) => h.textContent?.trim() === crashTitle)) w.__sbCrashes++;
      }).observe(document, { childList: true, subtree: true, characterData: true });
    }, CRASH_TITLE);
  });

  // The error screen ever shown, React's line for a crash its boundary caught, or an uncaught error.
  test.afterEach(async ({ page }) => {
    expect(await page.evaluate(() => (window as unknown as Spy).__sbCrashes), 'an error screen was shown').toBe(0);
    expect(crashLines, "React's line for a caught crash").toEqual([]);
    expect(pageErrors, 'an uncaught error').toEqual([]);
  });

  const built = (page: Page) => page.evaluate(() => (window as unknown as Spy).__sbBuilt);
  const reported = (page: Page) => page.evaluate(() => (window as unknown as Spy).__sbReported);
  // As pinch zoom can report it: the bar's bottom 235px above the window.
  const barReadsAbove = (page: Page) => page.evaluate(() => { (window as unknown as Spy).__sbShift = -300; });
  const barReadsRight = (page: Page) => page.evaluate(() => { (window as unknown as Spy).__sbShift = 0; });
  // Every observer, those built while the bar read above the window included, starts its band at 5rem.
  const expectBandsBelowBar = async (page: Page) => {
    const all = await built(page);
    expect(all.filter((b) => b.shifted), 'an observer built while the bar read above the window').not.toEqual([]);
    expect(new Set(all.map((b) => b.margin))).toEqual(new Set(['-80px 0px -80% 0px']));
  };

  for (const { name, path } of [{ name: 'type', path: TYPE }, { name: 'level', path: LEVEL }]) {
    test(`a ${name} page's filter press builds the band below the bar, which then follows a scroll back up`, async ({ page }) => {
      await page.goto(path);
      await expect(sections(page).nth(2)).toBeVisible();
      await barReadsAbove(page);
      await pill(page, 'NG+').dispatchEvent('click');
      await expect.poll(async () => (await built(page)).some((b) => b.shifted)).toBe(true);
      await expectBandsBelowBar(page);

      // Back up from a landing, the section above enters the band: one that started at the
      // window's top would already hold it, and the light would stay on the landed section.
      await barReadsRight(page);
      const [above, landed] = [await sections(page).nth(0).getAttribute('id'), await sections(page).nth(1).getAttribute('id')];
      await landAtAnchorLine(page, landed!);
      await expect.poll(() => lit(page)).toEqual([landed]);
      await page.evaluate(() => window.scrollBy(0, -100));
      await expect.poll(() => lit(page)).toEqual([above]);
    });
  }

  test("a walkthrough's data landing builds the band below the bar", async ({ page }) => {
    const held = await holdRoute(page, '**/api/walkthroughs/main-story/eye-of-the-hurricane');
    await page.goto(WALKTHROUGH);
    await held.seen;
    await barReadsAbove(page);
    held.release();
    await expect(page.locator('section > .walkthrough-content[id]').first()).toBeVisible();
    await expect.poll(async () => (await built(page)).some((b) => b.shifted)).toBe(true);
    await expectBandsBelowBar(page);
    await barReadsRight(page);
  });

  test('Forward into a type page already loaded builds the band below the bar', async ({ page }) => {
    await page.goto('/cosmetics');
    await page.locator(`main a[href="${TYPE}"]`).first().click();
    await expect(sections(page).first()).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/cosmetics$/);
    await barReadsAbove(page);
    await page.goForward();
    await expect(sections(page).first()).toBeVisible();
    await expect.poll(async () => (await built(page)).some((b) => b.shifted)).toBe(true);
    await expectBandsBelowBar(page);
    await barReadsRight(page);
  });

  test('a band measured with the bar in place keeps 5rem, in whole pixels, measured at each build', async ({ page }) => {
    await page.goto(TYPE);
    await expect(sections(page).first()).toBeVisible();
    expect(new Set((await built(page)).map((b) => b.margin))).toEqual(new Set(['-80px 0px -80% 0px']));

    await defaultFontSize(page, 20);
    await page.reload();
    await expect(sections(page).first()).toBeVisible();
    expect(new Set((await built(page)).map((b) => b.margin))).toEqual(new Set(['-100px 0px -80% 0px']));

    // The root's size changed on the page: the next build measures 5rem as 62.5px, and rounds it up.
    const before = (await built(page)).length;
    await page.evaluate(() => { document.documentElement.style.fontSize = '12.5px'; });
    await pill(page, 'NG+').dispatchEvent('click');
    await expect.poll(async () => new Set((await built(page)).slice(before).map((b) => b.margin))).toEqual(new Set(['-63px 0px -80% 0px']));
  });

  // In a short window too the band starts 5rem down and ends 2rem below that, however the bar reads.
  test("a short window's band built while the bar reads above the window still ends 112px down", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(TYPE);
    await expect(sections(page).nth(2)).toBeVisible();
    await barReadsAbove(page);
    await pill(page, 'NG+').dispatchEvent('click');
    await expect.poll(async () => (await built(page)).some((b) => b.shifted)).toBe(true);
    expect(new Set((await built(page)).map((b) => b.margin))).toEqual(new Set([shortBand(390)]));

    await barReadsRight(page);
    const landed = (await sections(page).nth(1).getAttribute('id'))!;
    await landAtAnchorLine(page, landed);
    await expect.poll(() => lit(page)).toEqual([landed]);
  });

  test('a window turned short while the bar reads above it builds its band below the bar', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(sections(page).nth(2)).toBeVisible();
    await barReadsAbove(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(async () => (await built(page)).some((b) => b.shifted)).toBe(true);
    expect(new Set((await built(page)).filter((b) => b.shifted).map((b) => b.margin))).toEqual(new Set([shortBand(390)]));
    await barReadsRight(page);
  });

  test('an observer the browser refuses on a rebuild turns the light off each time and keeps the page', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(page.locator(`section#${KEPT} article[id]`).first()).toBeVisible();
    await intoBand(page, `#${KEPT}`);
    await expect.poll(() => lit(page)).toEqual([KEPT]);

    await page.evaluate(() => { (window as unknown as Spy).__sbRefuse = true; });
    await pill(page, 'NG+').dispatchEvent('click');
    await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(0);
    await expectNothingLit(page);
    await expect(page.locator(`section#${KEPT} article[id]`).first()).toBeVisible();

    // Lit again by an observer the browser takes, then refused again: off again, with no second report.
    await page.evaluate(() => { (window as unknown as Spy).__sbRefuse = false; });
    await pill(page, 'All').dispatchEvent('click');
    await expect(page.locator(`section#${BROUGHT_BACK} article[id]`).first()).toBeVisible();
    await intoBand(page, `#${KEPT}`);
    await expect.poll(() => lit(page)).toEqual([KEPT]);
    await page.evaluate(() => { (window as unknown as Spy).__sbRefuse = true; });
    await pill(page, 'NG+').dispatchEvent('click');
    await expect(page.locator(`section#${BROUGHT_BACK}`)).toHaveCount(0);
    await expectNothingLit(page);
    expect(await reported(page)).toEqual(['rootMargin refused']);
  });

  // A short window's band is built again for each new height, which the browser refuses each time.
  test('an observer the browser refuses as the window turns short turns the light off and keeps the page', async ({ page }) => {
    await page.goto(LEVEL);
    await expect(page.locator(`section#${KEPT} article[id]`).first()).toBeVisible();
    await intoBand(page, `#${KEPT}`);
    await expect.poll(() => lit(page)).toEqual([KEPT]);

    await page.evaluate(() => { (window as unknown as Spy).__sbRefuse = true; });
    const before = (await built(page)).length;
    const since = async () => (await built(page)).slice(before).map((b) => b.margin);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(since).toEqual([shortBand(390)]);
    await expectNothingLit(page);
    await expect(page.locator(`section#${KEPT} article[id]`).first()).toBeVisible();
    await page.setViewportSize({ width: 844, height: 380 });
    await expect.poll(since).toEqual([shortBand(390), shortBand(380)]);
    expect(await reported(page)).toEqual(['rootMargin refused']);
  });

  test('a browser that refuses every observer reports only its first refusal in a page load', async ({ page }) => {
    await page.goto('/cosmetics');
    await page.evaluate(() => { (window as unknown as Spy).__sbRefuse = true; });
    // Refused from the type page's first observer, built while its answer is held.
    const held = await holdRoute(page, '**/api/cosmetics/nano-suits');
    await page.locator(`main a[href="${TYPE}"]`).first().click();
    await held.seen;
    await expect.poll(() => reported(page)).toEqual(['rootMargin refused']);
    held.release();
    await expect(sections(page).nth(2)).toBeVisible();

    // Refused again on the page, and on another page opened after Back.
    const builtSoFar = (await built(page)).length;
    await pill(page, 'NG+').dispatchEvent('click');
    await page.goBack();
    await expect(page).toHaveURL(/\/cosmetics$/);
    await page.locator('main a[href="/cosmetics/glasses"]').first().click();
    await expect(sections(page).first()).toBeVisible();
    await expect.poll(async () => (await built(page)).length).toBeGreaterThanOrEqual(builtSoFar + 2);
    // And no refusal builds another on its own.
    const settled = (await built(page)).length;
    await page.evaluate(() => new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 300)))));
    expect((await built(page)).length, 'an observer built after the page settled').toBe(settled);
    expect(await reported(page)).toEqual(['rootMargin refused']);
  });
});
