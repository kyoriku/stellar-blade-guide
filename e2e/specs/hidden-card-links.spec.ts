import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { buildSlugMap } from '../../client/src/utils/slugify';
import { cycleLabel } from '../../client/src/constants/cycleLabels';
import { REVEAL_COPY } from '../../client/src/constants/revealCopy';
import { levelSectionId, typeLevelId, typeSectionId } from '../../client/src/utils/pageAnchors';

// A link or a search result to a card on its type page shows the card though a filter hides
// it: each filter that hides it goes back to All, A-Z stays, the page lands on the card and a
// screen reader hears why. Back puts back the filter the link was followed from; Back and
// Forward never reveal. Back and Forward check state, never offsets. A link within a level
// page does the same for the section or card it names, and a link within a type page for a
// level or section, turning A-Z off too, since A-Z shows none.

const TYPE = '/cosmetics/nano-suits';
const DOCUMENTS = '/collectibles/documents';
const OFFSET = 97;
const CARDS = 'section[id] article[id]';

type Card = { id: number; title: string; cycle: string; subtype?: string | null; description: { type: string; content?: string } };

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
  return { ...pair, anchor, href: `${TYPE}#${anchor}`, slugs, cards };
}

const pill = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });
const pressed = (page: Page, label: string) => expect(pill(page, label)).toHaveAttribute('aria-pressed', 'true');
const azToggle = (page: Page) => page.getByRole('button', { name: 'A–Z', exact: true });
const note = (page: Page) => page.locator('span.sr-only[aria-live="polite"]').filter({ hasText: / (set to All|turned off) to show / });
const cardIds = (page: Page) => page.evaluate((sel) => [...document.querySelectorAll(sel)].map(a => a.id), CARDS);
const press = (page: Page, href: string) => page.locator(`article a[href="${href}"]`).first().evaluate(a => (a as HTMLElement).click());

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

async function chooseResult(page: Page) {
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Search…').fill('e2e');
  const row = page.locator('.animate-drop-in a').first();
  await expect(row).toBeVisible();
  await row.click();
}

test.describe('links to hidden cards, desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a link to a card the cycle filter hides puts the pills back to All and lands on it', async ({ page }) => {
    const { source, target, anchor, href } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(0);

    // A real click, which focuses the link as a reader's does.
    await page.locator(`article a[href="${href}"]`).first().click();
    await pressed(page, 'All');
    await expectLanded(page, anchor);
    await expect(note(page)).toHaveText(REVEAL_COPY.shown(target.title));
    await expect(page.locator(`article[id="${anchor}"]`).getByRole('heading')).toBeFocused();
    // A filter press clears it, so the next reveal reads out again.
    await pill(page, cycleLabel(source.cycle)).click();
    await expect(note(page)).toHaveCount(0);
  });

  test('Enter on that link does the same, with A-Z left on', async ({ page }) => {
    const { source, anchor, href } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await azToggle(page).click();
    await page.locator(`article a[href="${href}"]`).first().focus();
    await page.keyboard.press('Enter');
    await pressed(page, 'All');
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expectLanded(page, anchor);
    await expect(page.locator(`article[id="${anchor}"]`).getByRole('heading')).toBeFocused();
  });

  test('a search result for a card the filter hides shows it', async ({ page }) => {
    const { source, target, anchor } = await crossCyclePair(page);
    await stubSearch(page, `${TYPE}#${anchor}`, 'cosmetics');
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await chooseResult(page);
    await pressed(page, 'All');
    await expectLanded(page, anchor);
    await expect(note(page)).toHaveText(REVEAL_COPY.shown(target.title));
  });

  test('a result for a document the subtype filter hides puts the subtype back to All, A-Z staying on', async ({ page }) => {
    const docs = await typeCards(page, DOCUMENTS);
    const slugs = buildSlugMap(docs);
    const shownSubtype = docs.find(d => d.subtype)!.subtype!;
    const hidden = docs.find(d => d.subtype && d.subtype !== shownSubtype)!;
    await stubSearch(page, `${DOCUMENTS}#${slugs.get(hidden.id)}`, 'collectibles');
    await page.goto(DOCUMENTS);
    await page.locator(CARDS).first().waitFor();
    const select = page.locator('select[title$="of a specific subtype"]');
    await select.selectOption(shownSubtype);
    await azToggle(page).click();
    await chooseResult(page);
    await expect(select).toHaveValue('All');
    await expect(azToggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expectLanded(page, slugs.get(hidden.id)!);
    await expect(note(page)).toHaveText(REVEAL_COPY.shown(hidden.title));
    // A subtype press clears it, so the next reveal reads out again.
    await select.selectOption(shownSubtype);
    await expect(note(page)).toHaveCount(0);
  });

  test('a link to a card the filter shows changes nothing', async ({ page }) => {
    const { source, slugs, cards } = await crossCyclePair(page);
    const visible = cards.filter(c => c.cycle === source.cycle);
    const card = visible[Math.floor(visible.length / 2)];
    await stubSearch(page, `${TYPE}#${slugs.get(card.id)}`, 'cosmetics');
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await chooseResult(page);
    await expectLanded(page, slugs.get(card.id)!);
    await pressed(page, cycleLabel(source.cycle));
    await expect(note(page)).toHaveCount(0);
  });

  test('Back puts back the filter the link was followed from, and Forward the All it showed', async ({ page }) => {
    const { source, anchor, href } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    const ids = await cardIds(page);
    await press(page, href);
    await expectLanded(page, anchor);

    await expect(note(page)).toHaveCount(1);

    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    await pressed(page, cycleLabel(source.cycle));
    expect(await cardIds(page)).toEqual(ids);
    await expect(note(page)).toHaveCount(0);
    await page.goForward();
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(anchor);
    await pressed(page, 'All');
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(1);
  });

  // Back and Forward never reveal: an entry whose own filter hides its target gets that
  // filter back.
  test('Back to an entry whose filter hides its own card keeps the filter', async ({ page }) => {
    const { source, anchor, href, slugs, cards } = await crossCyclePair(page);
    const other = cards.filter(c => c.cycle === source.cycle)[0];
    await stubSearch(page, `${TYPE}#${slugs.get(other.id)}`, 'cosmetics');
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await press(page, href);
    await expectLanded(page, anchor);
    // On the target's entry, the source's cycle hides the target.
    await pill(page, cycleLabel(source.cycle)).click();
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(0);
    // A result for a card that cycle shows: a new entry, no reveal.
    await chooseResult(page);
    await expectLanded(page, slugs.get(other.id)!);
    await pressed(page, cycleLabel(source.cycle));

    await page.goBack();
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(anchor);
    await pressed(page, cycleLabel(source.cycle));
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(0);
  });

  // A fragment typed into the address bar is a new entry with no filters of its own.
  test('a typed fragment opens the full list, with nothing read out', async ({ page }) => {
    const { source, anchor } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await page.goto(`${TYPE}#${encodeURIComponent(anchor)}`);
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(anchor);
    await pressed(page, 'All');
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(1);
    await expect(note(page)).toHaveCount(0);
  });

  test('a result chosen while the page loads shows its card once the data is here', async ({ page }) => {
    const { source, target, anchor } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    // A reload keeps the filter; held, its data leaves the page loading.
    const held = await holdRoute(page, `**/api${TYPE}`);
    await stubSearch(page, `${TYPE}#${anchor}`, 'cosmetics');
    await page.reload();
    await held.seen;
    await expect(page.locator('#skeleton-1')).toBeVisible();
    await chooseResult(page);
    held.release();
    await expectLanded(page, anchor);
    await pressed(page, 'All');
    await expect(note(page)).toHaveText(REVEAL_COPY.shown(target.title));
  });

  // Until the reveal has run, the entry keeps no filter, so Back and Forward meanwhile can't
  // leave it remembering the one that hides its card.
  test('Back before a waiting result shows its card leaves that entry showing it on Forward', async ({ page }) => {
    const { source, anchor } = await crossCyclePair(page);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    const held = await holdRoute(page, `**/api${TYPE}`);
    await stubSearch(page, `${TYPE}#${anchor}`, 'cosmetics');
    await page.reload();
    await held.seen;
    await expect(page.locator('#skeleton-1')).toBeVisible();
    await chooseResult(page);
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(anchor);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    held.release();
    await page.locator(CARDS).first().waitFor();
    await pressed(page, cycleLabel(source.cycle));

    await page.goForward();
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(anchor);
    await pressed(page, 'All');
    await expect(page.locator(`article[id="${anchor}"]`)).toHaveCount(1);
  });
});

test.describe('links to hidden cards, phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a drawer search result for a card the filter hides shows it', async ({ page }) => {
    const { source, anchor } = await crossCyclePair(page);
    await stubSearch(page, `${TYPE}#${anchor}`, 'cosmetics');
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(source.cycle)).click();
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    await page.locator('#mobile-menu input[name="text"]').fill('e2e');
    await page.locator(`#mobile-menu a[href="${TYPE}#${anchor}"]`).click();
    await pressed(page, 'All');
    await expect(page.locator(`article[id="${anchor}"]`).getByRole('heading')).toBeFocused();
  });
});

const LEVEL = '/levels/xion';

type LevelCard = { id: number; cycle: string; description: { type: string; content?: string } };
type Place = { location_name: string; collectibles: LevelCard[] };

// Xion, with a link to the first section `pick` chooses added to the first text description of
// a card outside Base, whose cycle the tests filter by.
async function levelLink(page: Page, pick: (place: Place, cycle: string) => boolean) {
  const res = await page.request.get(`/api${LEVEL}`);
  expect(res.status()).toBe(200);
  const places = (await res.json()) as Place[];
  const source = places.flatMap(p => p.collectibles).find(c => c.cycle !== 'Base' && c.description.type === 'text');
  expect(source, `a ${LEVEL} card outside Base has a text description`).toBeTruthy();
  const place = places.find(p => pick(p, source!.cycle));
  expect(place, `${LEVEL} has the section the test needs`).toBeTruthy();
  const id = levelSectionId(place!.location_name);
  await page.route(`**/api${LEVEL}`, async route => {
    const response = await route.fetch();
    const data = (await response.json()) as Place[];
    const card = data.flatMap(p => p.collectibles).find(c => c.id === source!.id)!;
    card.description.content += ` [[levels/xion#${id}|E2E section]]`;
    await route.fulfill({ response, json: data });
  });
  return { cycle: source!.cycle, place: place!, id };
}

test.describe('links to hidden sections on a level page, desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a link to a section the cycle filter hides puts the pills back to All and lands on it', async ({ page }) => {
    const { cycle, place, id } = await levelLink(page, (p, c) => p.collectibles.every(card => card.cycle !== c));
    await page.goto(LEVEL);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(cycle)).click();
    await expect(page.locator(`section[id="${id}"]`)).toHaveCount(0);

    // A real click, which focuses the link as a reader's does.
    await page.getByRole('link', { name: 'E2E section', exact: true }).click();
    await pressed(page, 'All');
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.shown(place.location_name));
    await expect(page.locator(`[id="${id}"] > [data-location-heading]`)).toBeFocused();
    // A pill press clears it, so the next reveal reads out again.
    await pill(page, cycleLabel(cycle)).click();
    await expect(note(page)).toHaveCount(0);
  });

  test('a link to a section the filter shows changes nothing', async ({ page }) => {
    const { cycle, id } = await levelLink(page, (p, c) => p.collectibles.some(card => card.cycle === c));
    await page.goto(LEVEL);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(cycle)).click();
    await page.getByRole('link', { name: 'E2E section', exact: true }).click();
    await expectLanded(page, id);
    await pressed(page, cycleLabel(cycle));
    await expect(note(page)).toHaveCount(0);
  });
});

type TypeLevel = { level_name: string; locations: { location_name: string; collectibles: Card[] }[] };

// A type page with a link added to a card's text description: the first card `source` accepts
// for which `target` picks a level or section, which the link names.
async function typeLink(
  page: Page,
  path: string,
  source: (card: Card) => boolean,
  target: (levels: TypeLevel[], from: Card) => string | undefined,
) {
  const res = await page.request.get(`/api${path}`);
  expect(res.status()).toBe(200);
  const levels = (await res.json()) as TypeLevel[];
  let found: { from: Card; id: string } | undefined;
  for (const card of levels.flatMap(l => l.locations.flatMap(loc => loc.collectibles))) {
    if (card.description.type !== 'text' || !source(card)) continue;
    const id = target(levels, card);
    if (id) { found = { from: card, id }; break; }
  }
  expect(found, `${path} has a card with a text description and the level or section the test needs`).toBeTruthy();
  const { from, id } = found!;
  await page.route(`**/api${path}`, async route => {
    const response = await route.fetch();
    const data = (await response.json()) as TypeLevel[];
    const card = data.flatMap(l => l.locations.flatMap(loc => loc.collectibles)).find(c => c.id === from.id)!;
    card.description.content += ` [[${path.slice(1)}#${id}|E2E section]]`;
    await route.fulfill({ response, json: data });
  });
  return { from, id, levels };
}

// The first section after `from`'s own whose cards `pick` accepts.
function sectionAfter(levels: TypeLevel[], from: Card, pick: (cards: Card[]) => boolean) {
  const places = levels.flatMap(l => l.locations.map(loc => ({ level: l.level_name, loc })));
  const at = places.findIndex(p => p.loc.collectibles.some(c => c.id === from.id));
  const place = places.slice(at + 1).find(p => pick(p.loc.collectibles));
  return place && typeSectionId(place.level, place.loc.location_name);
}

const holds = (loc: TypeLevel['locations'][number], cycle: string) => loc.collectibles.some(c => c.cycle === cycle);

// The first level after `from`'s own that `pick` accepts, short of the last, whose landing the
// page's end may cut short.
function levelAfter(levels: TypeLevel[], from: Card, pick: (level: TypeLevel) => boolean) {
  const at = levels.findIndex(l => l.locations.some(loc => loc.collectibles.some(c => c.id === from.id)));
  const level = levels.slice(at + 1, -1).find(pick);
  return level && typeLevelId(level.level_name);
}

const link = (page: Page) => page.getByRole('link', { name: 'E2E section', exact: true });
const sectionHeading = (page: Page, id: string) => page.locator(`[id="${id}"] > [data-location-heading]`);
// The heading as a reader hears it, read as heading-outline.spec.ts reads it.
const headingName = async (page: Page, id: string) => (await sectionHeading(page, id).innerText()).replace(/\s+/g, ' ').trim();
const azOn = (page: Page, on: boolean) => expect(azToggle(page)).toHaveAttribute('aria-pressed', String(on));

test.describe('links to hidden levels and sections on a type page, desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('a link to a section under A-Z turns A-Z off and lands on it', async ({ page }) => {
    const { id } = await typeLink(page, TYPE, () => true, (levels, from) => sectionAfter(levels, from, () => true));
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await azToggle(page).click();
    await expect(page.locator(`section[id="${id}"]`)).toHaveCount(0);

    // A real click, which focuses the link as a reader's does.
    await link(page).click();
    await azOn(page, false);
    await pressed(page, 'All');
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.azOff(await headingName(page, id)));
    await expect(sectionHeading(page, id)).toBeFocused();
    // An A-Z press clears it, so the next reveal reads out again.
    await azToggle(page).click();
    await expect(note(page)).toHaveCount(0);
  });

  test('a link to a section the cycle filter hides puts the pills back to All', async ({ page }) => {
    const { from, id } = await typeLink(page, TYPE, c => c.cycle !== 'Base',
      (levels, from) => sectionAfter(levels, from, cards => cards.every(c => c.cycle !== from.cycle)));
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(from.cycle)).click();
    await expect(page.locator(`section[id="${id}"]`)).toHaveCount(0);
    await link(page).click();
    await pressed(page, 'All');
    await azOn(page, false);
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.shown(await headingName(page, id)));
    await expect(sectionHeading(page, id)).toBeFocused();
  });

  test('under A-Z with a filter that shows the section, only A-Z goes off', async ({ page }) => {
    const { from, id } = await typeLink(page, TYPE, c => c.cycle !== 'Base',
      (levels, from) => sectionAfter(levels, from, cards => cards.some(c => c.cycle === from.cycle)));
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(from.cycle)).click();
    await azToggle(page).click();
    await link(page).click();
    await azOn(page, false);
    await pressed(page, cycleLabel(from.cycle));
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.azOff(await headingName(page, id)));
  });

  test('a link to a level under A-Z turns A-Z off and lands on its first section', async ({ page }) => {
    let level = '';
    const { id } = await typeLink(page, TYPE, () => true, levels => {
      // A level past the first, with more than one section.
      level = levels.find((l, i) => i > 0 && l.locations.length > 1)?.level_name ?? '';
      return level ? typeLevelId(level) : undefined;
    });
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await azToggle(page).click();
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(0);
    await link(page).click();
    await azOn(page, false);
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.azOff(level));
    await expect(page.locator(`[id="${id}"] > section > [data-location-heading]`).first()).toBeFocused();
  });

  test('under A-Z with a filter that shows the level in part, only A-Z goes off', async ({ page }) => {
    // A level whose first section lacks the card's cycle while another holds it.
    const { from, id, levels } = await typeLink(page, TYPE, c => c.cycle !== 'Base', (levels, from) =>
      levelAfter(levels, from, l => !holds(l.locations[0], from.cycle) && l.locations.some(loc => holds(loc, from.cycle))));
    const level = levels.find(l => typeLevelId(l.level_name) === id)!;
    const hidden = typeSectionId(level.level_name, level.locations[0].location_name);
    const shown = typeSectionId(level.level_name, level.locations.find(loc => holds(loc, from.cycle))!.location_name);
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(from.cycle)).click();
    await azToggle(page).click();
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(0);
    await link(page).click();
    await azOn(page, false);
    await pressed(page, cycleLabel(from.cycle));
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.azOff(level.level_name));
    await expect(page.locator(`section[id="${hidden}"]`)).toHaveCount(0);
    // Focus goes to the first section the filter shows.
    await expect(sectionHeading(page, shown)).toBeFocused();
  });

  test('under A-Z with a filter that hides the level, A-Z goes off and the pills go back to All', async ({ page }) => {
    // A level holding none of the card's cycle.
    const { from, id, levels } = await typeLink(page, TYPE, c => c.cycle !== 'Base', (levels, from) =>
      levelAfter(levels, from, l => !l.locations.some(loc => holds(loc, from.cycle))));
    const level = levels.find(l => typeLevelId(l.level_name) === id)!;
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(from.cycle)).click();
    await azToggle(page).click();
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(0);
    await link(page).click();
    await pressed(page, 'All');
    await azOn(page, false);
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.azOffAndShown(level.level_name));
    await expect(sectionHeading(page, typeSectionId(level.level_name, level.locations[0].location_name))).toBeFocused();
  });

  test('a link to a section the view shows changes nothing', async ({ page }) => {
    const { from, id } = await typeLink(page, TYPE, c => c.cycle !== 'Base',
      (levels, from) => sectionAfter(levels, from, cards => cards.some(c => c.cycle === from.cycle)));
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await pill(page, cycleLabel(from.cycle)).click();
    await link(page).click();
    await expectLanded(page, id);
    await pressed(page, cycleLabel(from.cycle));
    await azOn(page, false);
    await expect(note(page)).toHaveCount(0);
  });

  test('on Documents, a section the subtype hides under A-Z turns A-Z off and puts the subtype back to All', async ({ page }) => {
    const { from, id } = await typeLink(page, DOCUMENTS, c => !!c.subtype,
      (levels, from) => sectionAfter(levels, from, cards => cards.every(c => c.subtype !== from.subtype)));
    const select = page.locator('select[title$="of a specific subtype"]');
    await page.goto(DOCUMENTS);
    await page.locator(CARDS).first().waitFor();
    await select.selectOption(from.subtype!);
    await azToggle(page).click();
    await link(page).click();
    await expect(select).toHaveValue('All');
    await azOn(page, false);
    await expectLanded(page, id);
    await expect(note(page)).toHaveText(REVEAL_COPY.azOffAndShown(await headingName(page, id)));
    await expect(sectionHeading(page, id)).toBeFocused();
    // The A-Z button beside the subtype select clears it too.
    await azToggle(page).click();
    await expect(note(page)).toHaveCount(0);
  });

  test('Back puts A-Z back on, and Forward the sections the link showed', async ({ page }) => {
    const { id } = await typeLink(page, TYPE, () => true, (levels, from) => sectionAfter(levels, from, () => true));
    await page.goto(TYPE);
    await page.locator(CARDS).first().waitFor();
    await azToggle(page).click();
    await link(page).click();
    await expectLanded(page, id);

    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    await azOn(page, true);
    await expect(page.locator(`section[id="${id}"]`)).toHaveCount(0);
    await expect(note(page)).toHaveCount(0);
    await page.goForward();
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(id);
    await azOn(page, false);
    await expect(page.locator(`section[id="${id}"]`)).toHaveCount(1);
  });
});
