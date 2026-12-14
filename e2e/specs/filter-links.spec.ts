import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { buildSlugMap } from '../../client/src/utils/slugify';
import { cycleLabel } from '../../client/src/constants/cycleLabels';
import { filterParam } from '../../client/src/utils/addressFilters';
import { levelSectionId, typeLevelId } from '../../client/src/utils/pageAnchors';

// A link or a search result to a card, section or level on its own level or type page carries no
// filters, so it opens on All with A-Z off, in an entry of its own, and lands on its target; Back
// puts back the filtered address it was followed from. Back and Forward check state, never offsets.

const TYPE = '/cosmetics/nano-suits';
const LEVEL = '/levels/xion';
const OFFSET = 97;
const CARDS = 'section[id] article[id]';

type Card = { id: number; title: string; cycle: string; description: { type: string; content?: string } };

async function typeCards(page: Page, path: string): Promise<Card[]> {
  const res = await page.request.get(`/api${path}`);
  expect(res.status()).toBe(200);
  const levels = (await res.json()) as { locations: { collectibles: Card[] }[] }[];
  return levels.flatMap(l => l.locations.flatMap(loc => loc.collectibles));
}

// A Nano Suits card whose description links a card of another cycle on the same page.
async function crossCyclePair(page: Page) {
  const cards = await typeCards(page, TYPE);
  const slugs = buildSlugMap(cards);
  const bySlug = new Map(cards.map(c => [slugs.get(c.id)!, c]));
  const pair = cards.flatMap(source => [...(source.description.content ?? '').matchAll(/\[\[cosmetics\/nano-suits#([^|\]]+)\|/g)]
    .map(m => ({ source, target: bySlug.get(m[1])! }))
    .filter(p => p.target && p.target.cycle !== p.source.cycle))[0];
  expect(pair, `a ${TYPE} card links a card of another cycle on the page`).toBeTruthy();
  const anchor = slugs.get(pair.target.id)!;
  return { ...pair, anchor, href: `${TYPE}#${anchor}`, param: filterParam(cycleLabel(pair.source.cycle)) };
}

const pill = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });
const pressed = (page: Page, label: string) => expect(pill(page, label)).toHaveAttribute('aria-pressed', 'true');
const azToggle = (page: Page) => page.getByRole('button', { name: 'A–Z', exact: true });
const azOn = (page: Page, on: boolean) => expect(azToggle(page)).toHaveAttribute('aria-pressed', String(on));
const query = (page: Page) => page.evaluate(() => location.search);
const link = (page: Page) => page.getByRole('link', { name: 'E2E section', exact: true });

async function expectLanded(page: Page, id: string) {
  await expect(async () => {
    const top = await page.evaluate((id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const section = el.closest('section[id]');
      return Math.round((section?.querySelector('article') === el ? section! : el).getBoundingClientRect().top);
    }, id);
    expect(top, `#${id} on the page`).not.toBeNull();
    expect(Math.abs(top! - OFFSET)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 10_000 });
}

async function stubSearch(page: Page, url: string, kind: string) {
  await page.route('**/api/search/**', route => route.fulfill({
    json: { query: 'e2e', total: 1, results: [{ kind, id: 1, title: 'E2E result', snippet: null, navigation_url: url, score: 4 }] },
  }));
}

// `path` with ` [[target|E2E section]]` added to the first text description `source` accepts.
async function addLink(page: Page, path: string, target: string, source: (card: Card) => boolean = () => true) {
  const flatten = (data: unknown): Card[] => (data as { locations?: { collectibles: Card[] }[]; collectibles?: Card[] }[])
    .flatMap(entry => entry.locations ? entry.locations.flatMap(loc => loc.collectibles) : entry.collectibles ?? []);
  await page.route(`**/api${path}`, async route => {
    const response = await route.fetch();
    const data: unknown = await response.json();
    const card = flatten(data).find(c => c.description.type === 'text' && source(c))!;
    card.description.content += ` [[${target}|E2E section]]`;
    await route.fulfill({ response, json: data });
  });
}

test.describe('links on a filtered page, desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a link to a card the filter hides opens on All with A–Z off, in its own entry, and lands on it', async ({ page }) => {
    const { source, anchor, href, param } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await azToggle(page).click();
    await expect.poll(() => query(page)).toBe(`?cycle=${param}&sort=a-z`);
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(0);

    // A real click, which focuses the link as a reader's does.
    await page.locator(`article a[href="${href}"]`).first().click();
    await pressed(page, 'All');
    await azOn(page, false);
    expect(await query(page)).toBe('');
    await expectLanded(page, anchor);
    await expect(page.locator(`article[id="${anchor}"]`).getByRole('heading')).toBeFocused();

    await page.goBack();
    await expect.poll(() => query(page)).toBe(`?cycle=${param}&sort=a-z`);
    await pressed(page, cycleLabel(source.cycle));
    await azOn(page, true);
    await page.goForward();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#${anchor}`);
    expect(await query(page)).toBe('');
    await pressed(page, 'All');
  });

  test('a link to a card the view shows drops the filters too', async ({ page }) => {
    const { anchor, href } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await azToggle(page).click();
    await expect.poll(() => query(page)).toBe('?sort=a-z');
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(1);
    await page.locator(`article a[href="${href}"]`).first().click();
    await azOn(page, false);
    expect(await query(page)).toBe('');
    await expectLanded(page, anchor);
  });

  test('a search result for a card on the open page opens on All and lands on it', async ({ page }) => {
    const { source, anchor } = await crossCyclePair(page);
    await stubSearch(page, `${TYPE}#${anchor}`, 'cosmetics');
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder('Search…').fill('e2e');
    await page.locator('.animate-drop-in a').first().click();
    await pressed(page, 'All');
    expect(await query(page)).toBe('');
    await expectLanded(page, anchor);
  });

  test('a link to a section on a filtered level page opens on All and lands on it', async ({ page }) => {
    const res = await page.request.get(`/api${LEVEL}`);
    const places = (await res.json()) as { location_name: string; collectibles: Card[] }[];
    const cycle = places.flatMap(p => p.collectibles).find(c => c.cycle !== 'Base')!.cycle;
    const place = places.find(p => p.collectibles.every(c => c.cycle !== cycle));
    expect(place, `a ${LEVEL} section holds no ${cycle} card`).toBeTruthy();
    const id = levelSectionId(place!.location_name);
    await addLink(page, LEVEL, `levels/xion#${id}`, c => c.cycle === cycle);
    await page.goto(LEVEL);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(cycle)).click();
    await expect(page.locator(`section[id="${id}"]`)).toHaveCount(0);

    await link(page).click();
    await pressed(page, 'All');
    expect(await query(page)).toBe('');
    await expectLanded(page, id);
    await expect(page.locator(`[id="${id}"] > [data-location-heading]`)).toBeFocused();
  });

  test('a link to a level under A–Z opens the grouped list and lands on its first section', async ({ page }) => {
    const res = await page.request.get(`/api${TYPE}`);
    const levels = (await res.json()) as { level_name: string; locations: unknown[] }[];
    // A level past the first and short of the last, with more than one section.
    const level = levels.slice(1, -1).find(l => l.locations.length > 1);
    expect(level, `${TYPE} has a middle level with more than one section`).toBeTruthy();
    const id = typeLevelId(level!.level_name);
    await addLink(page, TYPE, `${TYPE.slice(1)}#${id}`);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await azToggle(page).click();
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(0);

    await link(page).click();
    await azOn(page, false);
    expect(await query(page)).toBe('');
    await expectLanded(page, id);
    await expect(page.locator(`[id="${id}"] > section > [data-location-heading]`).first()).toBeFocused();
  });

  // Only an edited or stale address holds both: a press drops the fragment, a link the filters.
  test('an address with a filter and a fragment naming a card it hides keeps the filter and its address', async ({ page }) => {
    const { source, anchor, param } = await crossCyclePair(page);
    await page.goto(`${TYPE}?cycle=${param}#${anchor}`);
    await page.locator(CARDS).first().waitFor();
    await pressed(page, cycleLabel(source.cycle));
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => location.search + location.hash)).toBe(`?cycle=${param}#${anchor}`);
    expect(await page.evaluate(() => scrollY), 'nothing to land on').toBe(0);
  });
});

test.describe('links on a filtered page, phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a drawer search result for a card the filter hides opens on All and lands on it', async ({ page }) => {
    const { source, anchor } = await crossCyclePair(page);
    await stubSearch(page, `${TYPE}#${anchor}`, 'cosmetics');
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    await page.locator('#mobile-menu input[name="text"]').fill('e2e');
    await page.locator(`#mobile-menu a[href="${TYPE}#${anchor}"]`).click();
    await pressed(page, 'All');
    expect(await query(page)).toBe('');
    await expect(page.locator(`article[id="${anchor}"]`).getByRole('heading')).toBeFocused();
  });
});
