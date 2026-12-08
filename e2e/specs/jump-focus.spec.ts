import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { readFixtures } from '../helpers/db';
import { holdRoute } from '../helpers/route';
import { settle } from '../helpers/scroll';
import { buildSlugMap } from '../../client/src/utils/slugify';

// A link or a search result that lands on a card, a walkthrough section, or a level or type
// page's section hands focus to its heading (useHashJump), when focus was on that link or
// nowhere, so the next Tab carries on from what was opened. Back and Forward, a typed fragment,
// and focus someone moved elsewhere meanwhile, are left alone.

const TYPE = '/cosmetics/nano-suits';
const TYPE_API = `**/api${TYPE}`;
const WALKTHROUGH = '/walkthroughs/main-story/eye-of-the-hurricane';
const OFFSET = 97;

type Card = { id: number; title: string };

async function typeCards(page: Page, path: string): Promise<Card[]> {
  const res = await page.request.get(`/api${path}`);
  expect(res.status()).toBe(200);
  const levels = (await res.json()) as { locations: { collectibles: Card[] }[] }[];
  return levels.flatMap(l => l.locations.flatMap(loc => loc.collectibles));
}

// A same-page wikilink on a card, whose target is another card on the page.
async function samePageLink(page: Page): Promise<{ href: string; target: string }> {
  await page.locator('section[id] article[id]').first().waitFor();
  const found = await page.evaluate((path) => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>(`article a[href^="${path}#"]`)) {
      const href = a.getAttribute('href')!;
      const target = decodeURIComponent(href.slice(href.indexOf('#') + 1));
      const el = document.getElementById(target);
      if (el?.matches('article[id]') && !el.contains(a)) return { href, target };
    }
    return null;
  }, TYPE);
  expect(found, `a card on ${TYPE} links another card on it`).not.toBeNull();
  return found!;
}

async function stubSearch(page: Page, url: string, kind: string) {
  await page.route('**/api/search/**', route => route.fulfill({
    json: { query: 'e2e', total: 1, results: [{ kind, id: 1, title: 'E2E result', snippet: null, navigation_url: url, score: 4 }] },
  }));
}

async function chooseResult(page: Page) {
  // Ctrl+K opens the search once the page shows it.
  await expect(page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Search…').fill('e2e');
  const row = page.locator('.animate-drop-in a').first();
  await expect(row).toBeVisible();
  await row.click();
}

const cardHeading = (page: Page, id: string) => page.locator(`article[id="${id}"]`).getByRole('heading');
// A level or type page section's "Level · Location" heading.
const sectionHeading = (page: Page, id: string) => page.locator(`[id="${id}"] > [data-location-heading]`);
const searchButton = (page: Page) => page.getByRole('button', { name: 'Search (Ctrl+K)' });

// The fixture walkthrough, which shows no images, with these wikilinks after its first step.
async function walkthroughWithLinks(page: Page, links: string): Promise<string> {
  const fx = readFixtures();
  await page.route(`**/api/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`, async route => {
    const response = await route.fetch();
    const walkthrough = (await response.json()) as { content: { text: string }[] };
    walkthrough.content[0].text += ` ${links}`;
    await route.fulfill({ response, json: walkthrough });
  });
  return `/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`;
}

// Has the page jumped to `id` (its card, or the section its first card takes along)?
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

test.describe('focus after a jump, desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('Enter on a same-page link hands focus to the card it lands on, and Tab carries on from there', async ({ page }) => {
    await page.goto(TYPE);
    const { href, target } = await samePageLink(page);
    const link = page.locator(`article a[href="${href}"]`).first();
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(cardHeading(page, target)).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await page.evaluate((id) => document.getElementById(id)!.contains(document.activeElement), target),
      'the next Tab stays in the card it landed on').toBe(true);
  });

  test('a click on a same-page link hands focus to the card it lands on', async ({ page }) => {
    await page.goto(TYPE);
    const { href, target } = await samePageLink(page);
    await page.locator(`article a[href="${href}"]`).first().click();
    await expect(cardHeading(page, target)).toBeFocused();
  });

  test('the same link again hands focus back to the card', async ({ page }) => {
    await page.goto(TYPE);
    const { href, target } = await samePageLink(page);
    const link = page.locator(`article a[href="${href}"]`).first();
    await link.click();
    await expect(cardHeading(page, target)).toBeFocused();
    // The address already open: a replace. The click puts focus on the link first.
    await link.click();
    await expect(cardHeading(page, target)).toBeFocused();
  });

  test('a search result hands focus to the card it lands on', async ({ page }) => {
    const cards = await typeCards(page, TYPE);
    const id = buildSlugMap(cards).get(cards[Math.floor(cards.length / 2)].id)!;
    await stubSearch(page, `${TYPE}#${id}`, 'cosmetics');
    await page.goto('/privacy');
    await chooseResult(page);
    await expectLanded(page, id);
    await expect(cardHeading(page, id)).toBeFocused();
  });

  test("a search result for a walkthrough section hands focus to the section's heading", async ({ page }) => {
    await page.goto(WALKTHROUGH);
    await page.locator('div.walkthrough-content[id] h2').first().waitFor();
    const id = await page.evaluate(() => {
      const titled = [...document.querySelectorAll('div.walkthrough-content[id]')].filter(el => el.querySelector('h2'));
      return titled[Math.floor(titled.length / 2)].id;
    });
    await stubSearch(page, `${WALKTHROUGH}#${id}`, 'walkthrough');
    await page.goto('/privacy');
    await chooseResult(page);
    await expect(page.locator(`div.walkthrough-content[id="${id}"] h2`)).toBeFocused();
  });

  test("Enter on a link to a level page's section hands focus to its heading, and Tab carries on into it", async ({ page }) => {
    await page.goto(await walkthroughWithLinks(page, '[[levels/xion#gwen-hair-salon|E2E salon]]'));
    const link = page.getByRole('link', { name: 'E2E salon', exact: true });
    await link.focus();
    await page.keyboard.press('Enter');
    await expectLanded(page, 'gwen-hair-salon');
    await expect(sectionHeading(page, 'gwen-hair-salon')).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.getElementById('gwen-hair-salon')!.contains(document.activeElement)),
      'the next Tab stays in the section it landed on').toBe(true);
  });

  test("a click on a link to a type page's section or level hands focus to the heading it lands on", async ({ page }) => {
    const host = await walkthroughWithLinks(page,
      '[[collectibles/documents#xion-gwen-hair-salon|E2E type section]] [[collectibles/documents#xion|E2E type level]]');
    await page.goto(host);
    await page.getByRole('link', { name: 'E2E type section', exact: true }).click();
    await expectLanded(page, 'xion-gwen-hair-salon');
    await expect(sectionHeading(page, 'xion-gwen-hair-salon')).toBeFocused();

    await page.goto(host);
    await page.getByRole('link', { name: 'E2E type level', exact: true }).click();
    await expectLanded(page, 'xion');
    // A level shows its name on its first section's heading.
    await expect(page.locator('[id="xion"] > section').first().locator(':scope > [data-location-heading]')).toBeFocused();
  });

  test('Forward leaves focus where it is, even on nothing', async ({ page }) => {
    await page.goto(TYPE);
    const { href, target } = await samePageLink(page);
    await page.locator(`article a[href="${href}"]`).first().click();
    await expect(cardHeading(page, target)).toBeFocused();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());

    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    await page.goForward();
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(target);
    await expectLanded(page, target);
    expect(await page.evaluate(() => document.activeElement === document.body), 'focus still on nothing').toBe(true);
  });

  // The browser itself lands a typed fragment, and in Chrome a page load's first Back to an entry
  // with one, on the element holding the id, and focuses it when it can take focus. The comments
  // hold theirs on their header row, as a section holds its own, so neither heading takes focus.
  for (const id of ['gwen-hair-salon', 'comments']) {
    test(`a typed #${id} leaves focus on nothing`, async ({ page }) => {
      await page.goto('/levels/xion');
      await page.locator(`[id="${id}"]`).waitFor();
      await page.goto(`/levels/xion#${id}`);
      await settle(page);
      expect(await page.evaluate(() => document.activeElement === document.body), 'focus on nothing').toBe(true);
    });

    test(`Back to an entry with #${id}, which Chrome lands on the anchor, leaves focus on nothing`, async ({ page }) => {
      await page.goto(`/levels/xion#${id}`);
      await page.locator(`[id="${id}"]`).waitFor();
      await settle(page);
      await page.locator('footer').getByRole('link', { name: 'Privacy', exact: true }).click();
      await expect(page).toHaveURL(/\/privacy$/);
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/levels/xion#${id}$`));
      await settle(page);
      expect(await page.evaluate(() => document.activeElement === document.body), 'focus on nothing').toBe(true);
    });
  }

  test('focus moved elsewhere while the page loaded stays there', async ({ page }) => {
    const cards = await typeCards(page, TYPE);
    const id = buildSlugMap(cards).get(cards[Math.floor(cards.length / 2)].id)!;
    const held = await holdRoute(page, TYPE_API);
    await stubSearch(page, `${TYPE}#${id}`, 'cosmetics');
    await page.goto('/privacy');
    await chooseResult(page);
    await held.seen;
    await expect(page.locator('#skeleton-1')).toBeVisible();
    await searchButton(page).focus();
    held.release();
    await expectLanded(page, id);
    await expect(searchButton(page)).toBeFocused();
  });
});

test.describe('focus after a jump, phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a drawer search result hands focus to the card it lands on', async ({ page }) => {
    const cards = await typeCards(page, TYPE);
    const id = buildSlugMap(cards).get(cards[Math.floor(cards.length / 2)].id)!;
    await stubSearch(page, `${TYPE}#${id}`, 'cosmetics');
    await page.goto('/privacy');
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    await page.locator('#mobile-menu input[name="text"]').fill('e2e');
    await page.locator(`#mobile-menu a[href="${TYPE}#${id}"]`).click();
    await expect(cardHeading(page, id)).toBeFocused();
  });
});
