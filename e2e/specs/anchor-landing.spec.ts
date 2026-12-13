import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { readFixtures } from '../helpers/db';
import { holdRoute } from '../helpers/route';

// A link to another page opens at its top whatever its hash, as a link without one does
// (ScrollToTop): a hash that names nothing stays there, one that names something is landed on
// once it is on screen, and a page still loading shows its skeleton at the top. A link within
// the open page, Back, and Forward keep their own landing.

const OFFSET = 97; // the scroll-anchor margin from md up
const COMMENT_ID = 2147000001;

type Location = { level_id: number; location_name: string; collectibles: { title: string; description: { content: string } }[] };

const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
// A press with no scroll of Playwright's first.
const press = (link: Locator) => link.evaluate(a => (a as HTMLElement).click());

// The fixture card's wikilink points at `target`. The card ends Eidos 7, so its link sits deep
// in a long page.
async function pointFixtureLink(page: Page, target: string) {
  const fx = readFixtures();
  await page.route('**/api/levels/eidos-7', async route => {
    const response = await route.fetch();
    const locations = (await response.json()) as Location[];
    const card = locations.flatMap(l => l.collectibles).find(c => c.title === fx.collectibleTitle)!;
    card.description.content = card.description.content.replace('[[levels/eidos-7|', `[[${target}|`);
    await route.fulfill({ response, json: locations });
  });
}

// Opens Eidos 7 with the fixture card's link in view, deep down the page, and gives the link.
async function deepLink(page: Page, target: string): Promise<Locator> {
  await pointFixtureLink(page, target);
  await page.goto('/levels/eidos-7');
  const link = page.getByRole('link', { name: 'Eidos 7 page', exact: true });
  await link.scrollIntoViewIfNeeded();
  expect(await scrollY(page), 'the link sits deep in the page').toBeGreaterThan(2000);
  return link;
}

// Has the page jumped to `id` (its card or section, or the section its first card takes along)?
async function expectLanded(page: Page, id: string) {
  await expect(async () => {
    const top = await page.evaluate((id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const section = el.closest('section[id]');
      return Math.round((section?.querySelector('article') === el ? section! : el).getBoundingClientRect().top);
    }, id);
    expect(top).not.toBeNull();
    expect(Math.abs(top! - OFFSET)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 10_000 });
}

// The scrolls the app asks for: by window.scrollTo, what it asks for, and a jump's (scrollToElement's
// scrollIntoView to the start), where it lands. The browser's own restore goes around both.
async function spyOnAppScrolls(page: Page) {
  await page.addInitScript(() => {
    const calls: number[] = [];
    (window as unknown as { appScrolls: number[] }).appScrolls = calls;
    const original = window.scrollTo.bind(window) as (...args: unknown[]) => void;
    window.scrollTo = ((...args: unknown[]) => {
      const [a, b] = args;
      calls.push(typeof a === 'object' && a !== null ? Number((a as ScrollToOptions).top) : Number(b));
      original(...args);
    }) as typeof window.scrollTo;
    const intoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
      intoView.call(this, arg);
      if (typeof arg === 'object' && arg.block === 'start') calls.push(window.scrollY);
    };
  });
}

const appScrolls = (page: Page) => page.evaluate(() => [...(window as unknown as { appScrolls: number[] }).appScrolls]);

// Two idle callbacks, which wait for React's render of a link and its commit, where ScrollToTop
// scrolls, however slow the CPU.
const idle = (page: Page) => page.evaluate(() =>
  new Promise(done => requestIdleCallback(() => requestIdleCallback(() => done(null)))));

test.describe('where a link with a hash lands', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  for (const { kind, target, heading, content } of [
    { kind: 'level', target: 'levels/xion#e2e-no-such-place', heading: 'Xion', content: 'section[id] article[id]' },
    { kind: 'type', target: 'collectibles/camps#e2e-no-such-card', heading: 'Camps', content: 'section[id] article[id]' },
    { kind: 'walkthrough', target: 'walkthroughs/main-story/scavenger-adam#e2e-no-such-section', heading: 'Scavenger Adam', content: 'section > div.walkthrough-content[id]' },
  ]) {
    test(`a link to a ${kind} page whose anchor names nothing opens at the top`, async ({ page }) => {
      const link = await deepLink(page, target);
      await press(link);
      await expect(h1(page)).toHaveText(heading);
      await page.locator(content).first().waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
        'the page can scroll, so the top means something').toBeGreaterThan(2000);
      expect(await scrollY(page)).toBe(0);
    });
  }

  test('a link to an anchor the open page lacks leaves the reader where they are', async ({ page }) => {
    const link = await deepLink(page, 'levels/eidos-7#e2e-no-such-place');
    const before = await scrollY(page);
    await press(link);
    await expect(page).toHaveURL(/\/levels\/eidos-7#e2e-no-such-place$/);
    await idle(page);
    expect(await scrollY(page)).toBe(before);
  });

  test('a page still loading shows its skeleton at the top, then lands on the anchor', async ({ page }) => {
    const held = await holdRoute(page, '**/api/levels/xion');
    const link = await deepLink(page, 'levels/xion#gwen-hair-salon');
    await press(link);
    await held.seen;
    await expect(page.locator('#skeleton-1')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
      'the skeleton can scroll, so the top means something').toBeGreaterThan(0);
    expect(await scrollY(page)).toBe(0);
    held.release();
    await expectLanded(page, 'gwen-hair-salon');
  });

  test("a link to another page's section, its data warmed by the link's hover, lands on it in one commit", async ({ page }) => {
    await spyOnAppScrolls(page);
    const link = await deepLink(page, 'levels/xion#gwen-hair-salon');
    const fetched = page.waitForResponse(r => new URL(r.url()).pathname === '/api/levels/xion' && r.ok());
    await link.hover();
    await (await fetched).finished();
    await idle(page);
    // A skeleton would mean the data wasn't cached, and the jump came in a later commit.
    await page.evaluate(() => {
      const w = window as unknown as { sawSkeleton: boolean };
      w.sawSkeleton = false;
      new MutationObserver(() => { if (document.getElementById('skeleton-1')) w.sawSkeleton = true; })
        .observe(document.body, { childList: true, subtree: true });
    });
    const before = (await appScrolls(page)).length;
    await press(link);
    await expectLanded(page, 'gwen-hair-salon');
    expect(await page.evaluate(() => (window as unknown as { sawSkeleton: boolean }).sawSkeleton)).toBe(false);
    expect((await appScrolls(page)).slice(before)[0], 'the top first, then the jump').toBe(0);
  });

  test('a link to a comment on another page ends centred on it once its thread loads', async ({ page }) => {
    const xion = (await (await page.request.get('/api/levels/xion')).json()) as Location[];
    const at = new Date().toISOString();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/comments/level/${xion[0].level_id}`, async route => {
      await held;
      await route.fulfill({
        json: [{
          id: COMMENT_ID, content_type: 'level', content_id: xion[0].level_id, parent_id: null,
          body: 'E2E comment', is_deleted: false, created_at: at, updated_at: at,
          user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [],
        }],
      });
    });
    const link = await deepLink(page, `levels/xion#comment-${COMMENT_ID}`);
    await press(link);
    await page.locator('section[id] article[id]').first().waitFor();
    release();
    const comment = page.locator(`#comment-${COMMENT_ID}`);
    await expect(comment).toBeVisible();
    // Where centring puts it: centring it again moves nothing.
    await expect.poll(() => comment.evaluate(el => {
      const before = window.scrollY;
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      const moved = Math.abs(window.scrollY - before);
      window.scrollTo({ top: before, behavior: 'instant' });
      return moved;
    })).toBeLessThanOrEqual(1);
    expect(await scrollY(page)).toBeGreaterThan(0);
  });

  test("Back to another page's anchor with no saved place jumps to it with no scroll to the top first", async ({ page }) => {
    await spyOnAppScrolls(page);
    await page.goto('/levels/xion#gwen-hair-salon');
    await expectLanded(page, 'gwen-hair-salon');
    // Pressed with no scroll of Playwright's first, so the entry keeps no place of its own.
    await press(page.locator('a').filter({ hasText: /^Next/ }));
    await expect(h1(page)).toHaveText('Wasteland');
    const before = (await appScrolls(page)).length;

    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#gwen-hair-salon');
    const landing = await page.evaluate(() => {
      const section = document.getElementById('gwen-hair-salon')!;
      return section.getBoundingClientRect().top + window.scrollY - (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(section).scrollMarginTop));
    });
    // The jump to the section is Back's one scroll, within the pixel a browser rounds it to: the page
    // is cached, so any scroll to the top would come first, in the same commit.
    const near = (ys: number[]) => ys.map(y => Math.abs(y - landing) < 1 ? 'the landing' : y);
    await expect.poll(async () => near((await appScrolls(page)).slice(before))).toContain('the landing');
    expect(near((await appScrolls(page)).slice(before))).toEqual(['the landing']);
  });

  test("Back to another page's anchor where the reader's place was saved returns to that place", async ({ page }) => {
    await spyOnAppScrolls(page);
    await page.goto('/levels/xion#gwen-hair-salon');
    await expectLanded(page, 'gwen-hair-salon');
    // Past the quiet after a load, the reader scrolls on, and the pause saves the place.
    await page.waitForTimeout(400);
    const place = await page.evaluate(() => { window.scrollTo(0, window.scrollY + 1500); return window.scrollY; });
    await page.waitForTimeout(400);
    await press(page.locator('a').filter({ hasText: /^Next/ }));
    await expect(h1(page)).toHaveText('Wasteland');
    const before = (await appScrolls(page)).length;

    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#gwen-hair-salon');
    // The saved place wins over the hash: Chromium lands on the section, and the app's one scroll
    // takes the reader back; no jump to the section, no scroll to the top.
    await expect.poll(() => scrollY(page)).toBe(place);
    await page.waitForTimeout(600);
    expect(await scrollY(page)).toBe(place);
    expect((await appScrolls(page)).slice(before)).toEqual([place]);
  });
});
