import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { readFixtures } from '../helpers/db';
import { buildSlugMap, sectionAnchor } from '../../client/src/utils/slugify';

// A detail page loads one gallery eagerly, its first image at fetchpriority high: the first
// where the page opens, from the section or card the hash it opened with names, or from the top
// for a visit or link without one or whose anchor names nothing. (A comment's hash, or the
// comments', takes the page's last gallery, which pageAnchors.test.ts pins.) A link within the
// open page leaves it, since lazy loading serves what that lands on, and a link to another page
// through the same component takes the hash that page opens with. Every image request is
// aborted, as only the attributes the page renders are checked. Which gallery each case expects
// is worked out here from the page's own data, not by the client's resolver.

type Card = {
  id: number; title: string; images: unknown[]; description: { type: string; content?: string };
};
type Location = { location_name: string; collectibles: Card[] };
type Level = { level_name: string; locations: Location[] };

const withImages = (cards: Card[], from = 0) =>
  cards.slice(from).find(card => card.images.length > 0)!;
const levelCardId = (card: Card) => `collectible-${card.id}`;

// A level page's cards in page order, and where a location's first card sits among them.
async function levelCards(page: Page, slug: string) {
  const res = await page.request.get(`/api/levels/${slug}`);
  expect(res.status()).toBe(200);
  const locations = (await res.json()) as Location[];
  const cards = locations.flatMap(l => l.collectibles);
  const firstOf = (name: string) =>
    cards.indexOf(locations.find(l => l.location_name === name)!.collectibles[0]);
  return { cards, firstOf };
}

// A type page's cards in page order, their ids, and where a level's location's first card sits.
async function typeCards(page: Page, path: string) {
  const res = await page.request.get(`/api/${path}`);
  expect(res.status()).toBe(200);
  const levels = (await res.json()) as Level[];
  const cards = levels.flatMap(l => l.locations.flatMap(loc => loc.collectibles));
  const firstOf = (level: string, name: string) => cards.indexOf(levels
    .find(l => l.level_name === level)!.locations.find(l => l.location_name === name)!.collectibles[0]);
  const ids = buildSlugMap(cards);
  return { cards, firstOf, id: (card: Card) => ids.get(card.id)! };
}

// The id of the card or section whose gallery a page shows first, from the page's own data.
async function firstGallery(page: Page, path: string): Promise<string> {
  if (path.startsWith('/levels/')) {
    const { cards } = await levelCards(page, path.slice('/levels/'.length));
    return levelCardId(withImages(cards));
  }
  if (path.startsWith('/walkthroughs/')) {
    const res = await page.request.get(`/api${path}`);
    expect(res.status()).toBe(200);
    type Section = { section_title?: string; order: number; images: unknown[] };
    const { content } = (await res.json()) as { content: Section[] };
    return sectionAnchor(content.find(section => section.images.length > 0)!);
  }
  const { cards, id } = await typeCards(page, path.slice(1));
  return id(withImages(cards));
}

// The fixture walkthrough, which shows no images, with these links after its first step.
async function openWithLinks(page: Page, links: string) {
  const fx = readFixtures();
  await page.route(`**/api/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`, async route => {
    const response = await route.fetch();
    const walkthrough = (await response.json()) as { content: { text: string }[] };
    walkthrough.content[0].text += ` ${links}`;
    await route.fulfill({ response, json: walkthrough });
  });
  await page.goto(`/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`);
}

// A level or type page whose first text description ends with `link`.
async function openWithCardLink(page: Page, path: string, link: string) {
  await page.route(`**/api${path}`, async route => {
    const response = await route.fetch();
    const json = (await response.json()) as (Location | Level)[];
    const cards = json.flatMap(entry => 'locations' in entry
      ? entry.locations.flatMap(loc => loc.collectibles) : entry.collectibles);
    const card = cards.find(c => c.description.type === 'text')!;
    card.description.content += ` ${link}`;
    await route.fulfill({ response, json });
  });
  await page.goto(path);
}

const follow = (page: Page, name: string) => page.getByRole('link', { name, exact: true }).click();

// The page has jumped to `id`: its card or section, or the section its first card takes along.
async function expectLanded(page: Page, id: string) {
  await expect(async () => {
    const offset = await page.evaluate((id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const section = el.closest('section[id]');
      const target = section?.querySelector('article') === el ? section! : el;
      return target.getBoundingClientRect().top - (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(target).scrollMarginTop));
    }, id);
    expect(offset).not.toBeNull();
    expect(Math.abs(offset!)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 10_000 });
}

// `owner`'s gallery loads eagerly, its first image at high priority, and every other lazily.
async function expectLoadsFirst(page: Page, owner: string) {
  const images = await page.evaluate(() => [...document.querySelectorAll('button.aspect-video img')]
    .map(img => ({
      owner: img.closest('article[id], div.walkthrough-content[id]')?.id ?? null,
      loading: img.getAttribute('loading'),
      priority: img.getAttribute('fetchpriority'),
    })));
  const own = images.filter(image => image.owner === owner);
  expect(own.length, `${owner} shows a gallery`).toBeGreaterThan(0);
  expect(own).toEqual(own.map((_, i) => ({ owner, loading: 'eager', priority: i === 0 ? 'high' : null })));
  expect(images.filter(image => image.owner !== owner && (image.loading !== 'lazy' || image.priority !== null)),
    'every other gallery loads lazily').toEqual([]);
}

test.describe('the gallery a page loads first', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context, page }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.route('https://img.stellarbladeguide.com/**', route => route.abort());
  });

  test("a link to a level page's section loads that section's first", async ({ page }) => {
    const { cards, firstOf } = await levelCards(page, 'xion');
    const landed = withImages(cards, firstOf('Gwen Hair Salon'));
    expect(landed.id, "the section sits below the page's first gallery").not.toBe(withImages(cards).id);
    await openWithLinks(page, '[[levels/xion#gwen-hair-salon|E2E salon]]');
    await follow(page, 'E2E salon');
    await expectLanded(page, 'gwen-hair-salon');
    await expectLoadsFirst(page, levelCardId(landed));
  });

  test("a link to a type page's section loads that section's first", async ({ page }) => {
    const { cards, firstOf, id } = await typeCards(page, 'collectibles/documents');
    const landed = withImages(cards, firstOf('Xion', 'Gwen Hair Salon'));
    expect(landed.id, "the section sits below the page's first gallery").not.toBe(withImages(cards).id);
    await openWithLinks(page, '[[collectibles/documents#xion-gwen-hair-salon|E2E type section]]');
    await follow(page, 'E2E type section');
    await expectLanded(page, 'xion-gwen-hair-salon');
    await expectLoadsFirst(page, id(landed));
  });

  test("a link to a type page's card loads that card's first", async ({ page }) => {
    const { cards, firstOf, id } = await typeCards(page, 'collectibles/documents');
    const card = cards[firstOf('Xion', 'Gwen Hair Salon') + 1];
    const landed = withImages(cards, cards.indexOf(card));
    expect(landed.id, "the card sits below the page's first gallery").not.toBe(withImages(cards).id);
    await openWithLinks(page, `[[collectibles/documents#${id(card)}|E2E type card]]`);
    await follow(page, 'E2E type card');
    await expectLanded(page, id(card));
    await expectLoadsFirst(page, id(landed));
  });

  test("a link to a walkthrough's section loads that section's first", async ({ page }) => {
    const res = await page.request.get('/api/walkthroughs/fishing/all-fish');
    const { content } = (await res.json()) as { content: { section_title?: string; images: unknown[] }[] };
    const at = content.findIndex(section => section.section_title === 'Halibut');
    expect(content[at].images.length, 'Halibut has a gallery').toBeGreaterThan(0);
    expect(at, 'below the first').toBeGreaterThan(content.findIndex(s => s.images.length > 0));
    // The fixture page is a walkthrough too, so the page stays mounted and takes All Fish's hash.
    await openWithLinks(page, '[[walkthroughs/fishing/all-fish#halibut|E2E halibut]]');
    await follow(page, 'E2E halibut');
    await expectLanded(page, 'halibut');
    await expectLoadsFirst(page, 'halibut');
  });

  for (const [kind, target] of [
    ['without an anchor', 'levels/xion'],
    ['whose anchor names nothing', 'levels/xion#e2e-no-such-place'],
  ]) {
    test(`a link ${kind} loads the page's first gallery first`, async ({ page }) => {
      const { cards } = await levelCards(page, 'xion');
      await openWithLinks(page, `[[${target}|E2E Xion]]`);
      await follow(page, 'E2E Xion');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Xion');
      await page.locator(`#${levelCardId(withImages(cards))}`).waitFor();
      await expectLoadsFirst(page, levelCardId(withImages(cards)));
    });
  }

  for (const [kind, path] of [
    ['level', '/levels/xion'],
    ['type', '/collectibles/documents'],
    ['walkthrough', '/walkthroughs/fishing/all-fish'],
  ]) {
    test(`a visit to a ${kind} page without an anchor loads its first gallery first`, async ({ page }) => {
      const first = await firstGallery(page, path);
      await page.goto(path);
      await page.locator(`[id="${first}"]`).waitFor();
      await expectLoadsFirst(page, first);
    });
  }

  test('a link within the open level page leaves the gallery it opened with', async ({ page }) => {
    const { cards } = await levelCards(page, 'xion');
    await openWithCardLink(page, '/levels/xion', '[[levels/xion#gwen-hair-salon|E2E salon]]');
    await follow(page, 'E2E salon');
    await expectLanded(page, 'gwen-hair-salon');
    await expectLoadsFirst(page, levelCardId(withImages(cards)));
  });

  test('a link within the open type page leaves the gallery it opened with', async ({ page }) => {
    const { cards, id } = await typeCards(page, 'collectibles/documents');
    await openWithCardLink(page, '/collectibles/documents',
      '[[collectibles/documents#xion-gwen-hair-salon|E2E salon]]');
    await follow(page, 'E2E salon');
    await expectLanded(page, 'xion-gwen-hair-salon');
    await expectLoadsFirst(page, id(withImages(cards)));
  });

  test('a link from a level page to another takes the hash the new page opens with', async ({ page }) => {
    const { cards } = await levelCards(page, 'wasteland');
    const card = cards[Math.floor(cards.length / 2)];
    const landed = withImages(cards, cards.indexOf(card));
    expect(landed.id, "the card sits below the page's first gallery").not.toBe(withImages(cards).id);
    await openWithCardLink(page, '/levels/xion', `[[levels/wasteland#${levelCardId(card)}|E2E card]]`);
    await follow(page, 'E2E card');
    await expectLanded(page, levelCardId(card));
    await expectLoadsFirst(page, levelCardId(landed));
  });

  test('a link from a type page to another takes the hash the new page opens with', async ({ page }) => {
    const { cards, id } = await typeCards(page, 'collectibles/camps');
    const card = cards[Math.floor(cards.length / 2)];
    const landed = withImages(cards, cards.indexOf(card));
    expect(landed.id, "the card sits below the page's first gallery").not.toBe(withImages(cards).id);
    await openWithCardLink(page, '/collectibles/documents', `[[collectibles/camps#${id(card)}|E2E camp]]`);
    await follow(page, 'E2E camp');
    await expectLanded(page, id(card));
    await expectLoadsFirst(page, id(landed));
  });
});
