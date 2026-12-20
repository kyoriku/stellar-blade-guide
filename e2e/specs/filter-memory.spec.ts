import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { filterParam } from '../../client/src/utils/addressFilters';

// A level or type page's filters live in its address's query (utils/addressFilters.ts), so Back,
// Forward, a reload and a shared link put them back, and the browser's restored scroll offset
// meets the layout it was saved under. A press rewrites the address in place, without the
// #fragment; a link or a new tab opens on All. These check state: the filters, the address, and
// the cards on screen, never a scroll offset, save where a press must move nothing.

const TYPE = '/cosmetics/nano-suits';
const DOCUMENTS = '/collectibles/documents';
const CARDS = 'section[id] article[id]';
const SITE = 'https://stellarbladeguide.com';

const pill = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });
const azToggle = (page: Page) => page.getByRole('button', { name: 'A–Z', exact: true });
const subtypeSelect = (page: Page) => page.locator('select[title$="of a specific subtype"]');
const cardIds = (page: Page) => page.evaluate((sel) => [...document.querySelectorAll(sel)].map(a => a.id), CARDS);
const pressed = (page: Page, label: string) => expect(pill(page, label)).toHaveAttribute('aria-pressed', 'true');
const query = (page: Page) => page.evaluate(() => location.search);
const hash = (page: Page) => page.evaluate(() => location.hash);

// A same-page wikilink on a card, to a card that stays on screen under All.
async function samePageLink(page: Page): Promise<string> {
  await page.locator(CARDS).first().waitFor();
  const href = await page.evaluate((path) => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>(`article a[href^="${path}#"]`)) {
      const href = a.getAttribute('href')!;
      if (document.getElementById(decodeURIComponent(href.slice(href.indexOf('#') + 1)))?.matches('article[id]')) return href;
    }
    return null;
  }, TYPE);
  expect(href, `a card on ${TYPE} links another card on it`).not.toBeNull();
  return href!;
}
const followLink = (page: Page, href: string) =>
  page.locator(`article a[href="${href}"]`).first().evaluate(a => (a as HTMLElement).click());

test.describe('filter memory', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('Back from the next type puts back the filters this one showed', async ({ page }) => {
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG+').click();
    await azToggle(page).click();
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(new RegExp(`${TYPE}\\?cycle=ng-plus&sort=a-z$`));
    const ids = await cardIds(page);

    await page.locator('a').filter({ hasText: /^Next/ }).click();
    await expect(page).not.toHaveURL(new RegExp(TYPE));
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'All');
    expect(await query(page), 'Next opens on All').toBe('');

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${TYPE}\\?cycle=ng-plus&sort=a-z$`));
    await pressed(page, 'NG+');
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'true');
    expect(await cardIds(page)).toEqual(ids);
  });

  test('Back from another page puts back the filter the level showed', async ({ page }) => {
    await page.goto('/levels/eidos-7');
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG++').click();
    await expect(page).toHaveURL(/\/levels\/eidos-7\?cycle=ng-plus-plus$/);
    // The address changes at the press; the cards change in the router's later render, with the pill.
    await pressed(page, 'NG++');
    const ids = await cardIds(page);
    await page.locator('footer a[href="/privacy"]').click();
    await expect(page).toHaveURL(/\/privacy$/);
    await page.goBack();
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'NG++');
    expect(await cardIds(page)).toEqual(ids);
  });

  // Xion holds no NG++, so a filter left over from Wasteland must not decide what Xion's
  // entry gets back.
  test('Back to a level puts back its cycle, though the level left was on one it lacks', async ({ page }) => {
    await page.goto('/levels/xion');
    await page.locator(CARDS).first().waitFor();
    await expect(pill(page, 'NG++'), 'Xion holds no NG++').toHaveCount(0);
    await pill(page, 'NG+').click();
    await page.locator('a[href="/levels/wasteland"]').filter({ hasText: /^Next/ }).click();
    await expect(page).toHaveURL(/\/levels\/wasteland$/);
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG++').click();

    await page.goBack();
    await expect(page).toHaveURL(/\/levels\/xion\?cycle=ng-plus$/);
    await pressed(page, 'NG+');
  });

  test("a reload keeps each page's filters, and a new tab opens on All", async ({ page, context }) => {
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG+').click();
    await azToggle(page).click();
    await page.reload();
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'NG+');
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'true');

    await page.goto('/levels/eidos-7');
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG++').click();
    await page.reload();
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'NG++');

    const tab = await context.newPage();
    await tab.goto(TYPE);
    await tab.locator(CARDS).first().waitFor();
    await pressed(tab, 'All');
    await expect(azToggle(tab)).toHaveAttribute('aria-pressed', 'false');
  });

  // A replace that kept the hash would land on its section again; this one leaves the reader at
  // the top, where they went after the jump.
  test("a press replaces the entry, drops the fragment, keeps another query and moves nothing", async ({ page }) => {
    await page.goto('/');
    await page.goto(`${TYPE}?ref=e2e`);
    await page.locator(CARDS).first().waitFor();
    await page.locator('aside nav a[href^="#"]').nth(1).click();
    await expect.poll(() => hash(page)).not.toBe('');
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    const length = await page.evaluate(() => history.length);

    await pill(page, 'NG+').evaluate(b => (b as HTMLElement).click());
    await pressed(page, 'NG+');
    await expect.poll(() => query(page)).toBe('?ref=e2e&cycle=ng-plus');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => scrollY), 'still at the top').toBe(0);
    expect(await hash(page), 'the fragment is gone').toBe('');
    expect(await page.evaluate(() => history.length), 'no new entry').toBe(length);

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test('All and A–Z off take the filters back out of the address', async ({ page }) => {
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG+').click();
    await azToggle(page).click();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus&sort=a-z');
    await pill(page, 'All').click();
    await expect.poll(() => query(page)).toBe('?sort=a-z');
    await azToggle(page).click();
    await expect.poll(() => query(page)).toBe('');
    await expect(page).toHaveURL(new RegExp(`${TYPE}$`));
  });

  // The router renders a new address in a transition: a press before that render lands must build
  // on the address the last press wrote, not on the filters still on screen.
  test('two presses before the page renders the first both apply', async ({ page }) => {
    await page.goto(`${TYPE}?cycle=ng-plus&sort=a-z`);
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'NG+');
    await page.evaluate(() => {
      const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name)!;
      button('All').click();
      button('A\u2013Z').click();
    });
    await expect.poll(() => query(page)).toBe('');
    await pressed(page, 'All');
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'false');
  });

  test('a shared address opens with its filters, and the canonical stays the bare path', async ({ page }) => {
    await page.goto(`${TYPE}?cycle=ng-plus&sort=a-z`);
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'NG+');
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute('href', `${SITE}${TYPE}`);
    await expect(page.locator('head meta[property="og:url"]')).toHaveAttribute('content', `${SITE}${TYPE}`);

    await page.goto('/levels/eidos-7?cycle=ng');
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'NG');
    await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute('href', `${SITE}/levels/eidos-7`);
  });

  test("Back and Forward on one page put back each entry's filter", async ({ page }) => {
    await page.goto(TYPE);
    const href = await samePageLink(page);
    await followLink(page, href);
    await expect.poll(() => hash(page)).not.toBe('');
    await pill(page, 'NG+').click();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus');

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${TYPE}$`));
    await pressed(page, 'All');
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`${TYPE}\\?cycle=ng-plus$`));
    await pressed(page, 'NG+');
  });

  // The entry's filter is back in the render React makes inside the popstate event, before
  // the browser restores the scroll offset it saved under that filter. A listener added after
  // the router's runs once that render is on the page.
  test('the filter is back while the popstate event is still being handled', async ({ page }) => {
    await page.goto(TYPE);
    const href = await samePageLink(page);
    await followLink(page, href);
    await expect.poll(() => hash(page)).not.toBe('');
    await pill(page, 'NG+').click();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus');
    await page.goBack();
    await pressed(page, 'All');

    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { pressedAtPop: string[] }).pressedAtPop = seen;
      window.addEventListener('popstate', () => {
        seen.push([...document.querySelectorAll('button[aria-pressed="true"][title^="Show "]')].map(b => b.textContent).join());
      });
    });
    await page.goForward();
    await expect.poll(() => page.evaluate(() => (window as unknown as { pressedAtPop: string[] }).pressedAtPop)).toEqual(['NG+']);
  });

  test('a reload and Back from another page keep the Documents subtype', async ({ page }) => {
    await page.goto(DOCUMENTS);
    await page.locator(CARDS).first().waitFor();
    const select = subtypeSelect(page);
    const subtype = (await select.locator('option:not([value="All"])').first().getAttribute('value'))!;
    await select.selectOption(subtype);
    await expect.poll(() => query(page)).toBe(`?subtype=${filterParam(subtype)}`);
    await page.reload();
    await page.locator(CARDS).first().waitFor();
    await expect(select).toHaveValue(subtype);
    await page.locator('footer a[href="/privacy"]').click();
    await expect(page).toHaveURL(/\/privacy$/);
    await page.goBack();
    await page.locator(CARDS).first().waitFor();
    await expect(select).toHaveValue(subtype);
  });

  test("a search pick opens on All in its own entry, and Back and Forward put back each entry's cycle", async ({ page }) => {
    const res = await page.request.get('/api/levels/eidos-7');
    expect(res.status()).toBe(200);
    const ngPlus = ((await res.json()) as { collectibles: { id: number; cycle: string }[] }[])
      .flatMap(loc => loc.collectibles).find(c => c.cycle === 'NG+')!;
    const fragment = `#collectible-${ngPlus.id}`;
    // A result for one of the level's NG+ cards: a second entry on the same page.
    await page.route('**/api/search/**', route => route.fulfill({
      json: { query: 'e2e', total: 1, results: [{ kind: 'level', id: 1, title: 'E2E result', snippet: null, navigation_url: `/levels/eidos-7${fragment}`, score: 4 }] },
    }));
    await page.goto('/levels/eidos-7');
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG+').click();
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder('Search…').fill('e2e');
    await page.locator('.animate-drop-in a').first().click();
    await expect.poll(() => hash(page)).toBe(fragment);
    expect(await query(page)).toBe('');
    await pressed(page, 'All');
    await pill(page, 'NG++').click();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus-plus');

    await page.goBack();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus');
    await pressed(page, 'NG+');
    await page.goForward();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus-plus');
    await pressed(page, 'NG++');
  });

  test("a value the page doesn't offer is taken out of the address, and other names stay", async ({ page }) => {
    for (const [address, kept, shown] of [
      ['/levels/xion?cycle=ng-plus-plus', '', 'All'],
      ['/levels/eidos-7?cycle=base', '', 'All'],
      ['/levels/eidos-7?cycle=NG-Plus', '', 'All'],
      ['/levels/eidos-7?cycle=ng-plus&cycle=ng-plus', '?cycle=ng-plus', 'NG+'],
      ['/levels/eidos-7?sort=a-z&ref=e2e', '?ref=e2e', 'All'],
      ['/levels/eidos-7?ref=e2e&cycle=bogus', '?ref=e2e', 'All'],
    ]) {
      await page.goto(address);
      await page.locator(CARDS).first().waitFor();
      await pressed(page, shown);
      await expect.poll(() => query(page), address).toBe(kept);
    }

    await page.goto(`${DOCUMENTS}?subtype=no-such-subtype&sort=a-z`);
    await page.locator(CARDS).first().waitFor();
    await expect(subtypeSelect(page)).toHaveValue('All');
    await expect.poll(() => query(page)).toBe('?sort=a-z');
  });

  test('while a reload that keeps a filter loads, the placeholders show it', async ({ page }) => {
    const placeholder = (label: string) => page.locator('div.rounded-lg.border').filter({ hasText: new RegExp(`^${label}$`) });
    await page.goto('/levels/eidos-7');
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG+').click();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus');
    const level = await holdRoute(page, '**/api/levels/eidos-7');
    await page.reload();
    await level.seen;
    await expect(placeholder('All')).toHaveClass(/text-gray-400/);
    level.release();
    await pressed(page, 'NG+');

    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await azToggle(page).click();
    await expect.poll(() => query(page)).toBe('?sort=a-z');
    const type = await holdRoute(page, `**/api${TYPE}`);
    await page.reload();
    await type.seen;
    await expect(placeholder('A–Z')).toHaveClass(/text-cyan-400/);
    type.release();
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test("a Contents jump keeps the entry's filters", async ({ page }) => {
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, 'NG+').click();
    await expect.poll(() => query(page)).toBe('?cycle=ng-plus');
    await page.locator('aside nav a[href^="#"]').first().click();
    await expect.poll(() => hash(page)).not.toBe('');
    expect(await query(page)).toBe('?cycle=ng-plus');
    await page.reload();
    await page.locator(CARDS).first().waitFor();
    await pressed(page, 'NG+');
  });

  test('Back between two entries of one page closes the lightbox', async ({ page }) => {
    await page.goto(TYPE);
    const href = await samePageLink(page);
    await followLink(page, href);
    await expect.poll(() => hash(page)).not.toBe('');
    await page.locator('article button[type="button"]').filter({ has: page.locator('img') }).first().click();
    await expect(page.locator('.yarl__portal')).toHaveCount(1);
    await page.goBack();
    await expect.poll(() => hash(page)).toBe('');
    await expect(page.locator('.yarl__portal')).toHaveCount(0);
  });

  // A page opening another level or type clears the Contents light during render. A Back that
  // cancels that page while it still renders leaves the screen as it was, though React may keep
  // what that render set: the light must still clear, and a pill must still apply.
  test.describe('after a Back cancels a page still rendering', () => {
    const heading = (page: Page) => page.locator('main h1');
    const lit = (page: Page) => page.locator('aside [aria-current="location"]');

    // A link to `href` in the navbar's `menu`, which stays on screen: at the top of a page its
    // controls are in view too, so nothing scrolls between the Back and the next press (a scroll
    // that moves the light renders the page, after which even useState applies the press).
    // Opened by Enter: a click's hover opens it and the click shuts it.
    async function menuLink(page: Page, menu: string, href: string) {
      const arrow = page.getByRole('button', { name: `Toggle ${menu} menu`, exact: true });
      await arrow.press('Enter');
      await expect(arrow).toHaveAttribute('aria-expanded', 'true');
      return page.locator(`[id="${await arrow.getAttribute('aria-controls')}"] a[href="${href}"]`);
    }

    // `start` reached by Back from `other`, so other's data is cached and it renders in full,
    // across React's yields.
    async function startByBack(page: Page, start: string, menu: string, other: string, name: string) {
      await page.goto(start);
      await page.locator(CARDS).first().waitFor();
      await (await menuLink(page, menu, other)).click();
      await expect(heading(page)).not.toHaveText(name);
      await page.locator(CARDS).first().waitFor();
      await page.goBack();
      await expect(heading(page)).toHaveText(name);
      await page.locator(CARDS).first().waitFor();
    }

    // Follows the menu's link to `other` and goes Back as React renders that page: StructuredData
    // turns its crumbs into JSON after the page has run its navigation block.
    async function cancel(page: Page, menu: string, other: string, name: string) {
      await page.evaluate((path) => {
        const w = window as unknown as { popped: boolean; headings: string[] };
        w.popped = false;
        w.headings = [document.querySelector('main h1')?.textContent ?? ''];
        addEventListener('popstate', () => { w.popped = true; }, { once: true });
        new MutationObserver(() => {
          const shown = document.querySelector('main h1')?.textContent ?? '';
          if (w.headings.at(-1) !== shown) w.headings.push(shown);
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
        const stringify = JSON.stringify;
        JSON.stringify = function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
          const [value] = args;
          if (Array.isArray(value) && value.some(crumb => (crumb as { path?: string } | null)?.path === path)) {
            JSON.stringify = stringify;
            setTimeout(() => history.back(), 0);
          }
          return stringify.apply(this, args);
        } as typeof JSON.stringify;
      }, other);
      await (await menuLink(page, menu, other)).click();
      await expect.poll(() => page.evaluate(() => (window as unknown as { popped: boolean }).popped), 'Back landed').toBe(true);
      await expect(heading(page)).toHaveText(name);
      expect(await page.evaluate(() => (window as unknown as { headings: string[] }).headings), `${other} never showed`)
        .toEqual([name]);
    }

    test('a level keeps its cycle, and All still applies', async ({ page }) => {
      await startByBack(page, '/levels/eidos-7', 'levels', '/levels/xion', 'Eidos 7');
      await pill(page, 'NG+').click();
      await pressed(page, 'NG+');
      await cancel(page, 'levels', '/levels/xion', 'Eidos 7');
      await pressed(page, 'NG+');
      await pill(page, 'All').click();
      await pressed(page, 'All');
    });

    test('Back to top still clears the Contents light', async ({ page }) => {
      await startByBack(page, '/levels/eidos-7', 'levels', '/levels/xion', 'Eidos 7');
      await page.locator('section[id]').nth(2).scrollIntoViewIfNeeded();
      await expect(lit(page), 'a section lit').toHaveCount(1);
      await cancel(page, 'levels', '/levels/xion', 'Eidos 7');
      await expect(lit(page), 'still lit').toHaveCount(1);
      await page.getByRole('button', { name: 'Back to top', exact: true }).click();
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
      await expect(lit(page)).toHaveCount(0);
    });
  });
});
