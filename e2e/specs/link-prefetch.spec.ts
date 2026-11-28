import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { readFixtures } from '../helpers/db';
import { buildSlugMap } from '../../client/src/utils/slugify';

// A hover on a link in seed text warms the page's data and the images of what the link lands
// on (usePrefetch): three cards from the section, level, or card its anchor names on a level or
// type page, or the page's first three when it names nothing, since the page then opens at its
// top. The links sit on the fixture walkthrough, which shows no images, so every image request
// is a warm. The expected cards come from the page's own data here, not from the client's
// resolver.

type Card = { id: number; title: string; images: { url: string }[] };
type Location = { location_name: string; collectibles: Card[] };
type Level = { level_name: string; locations: Location[] };

// The warm asks for one -w<width> variant of each stored file.
const stored = (url: string) => url.replace(/-w\d+\.webp$/, '.webp');
const files = (cards: Card[]) => cards.flatMap(c => c.images.map(i => i.url));
const missing = (seen: Set<string>, expected: string[]) => expected.filter(url => !seen.has(url));

// A level page's cards in page order, and where a location's first card sits among them.
async function levelCards(page: Page, slug: string) {
  const res = await page.request.get(`/api/levels/${slug}`);
  expect(res.status()).toBe(200);
  const locations = (await res.json()) as Location[];
  const cards = locations.flatMap(l => l.collectibles);
  const firstOf = (name: string) => {
    const location = locations.find(l => l.location_name === name);
    expect(location, `${slug} has ${name}`).toBeTruthy();
    return cards.indexOf(location!.collectibles[0]);
  };
  return { cards, firstOf };
}

// A type page's cards in page order, and where a level's location's first card sits among them.
async function typeCards(page: Page, path: string) {
  const res = await page.request.get(`/api/${path}`);
  expect(res.status()).toBe(200);
  const levels = (await res.json()) as Level[];
  const cards = levels.flatMap(l => l.locations.flatMap(loc => loc.collectibles));
  const firstOf = (level: string, name: string) => {
    const location = levels.find(l => l.level_name === level)?.locations.find(l => l.location_name === name);
    expect(location, `${path} has ${level} · ${name}`).toBeTruthy();
    return cards.indexOf(location!.collectibles[0]);
  };
  return { cards, firstOf };
}

// The fixture walkthrough with these links after its first step, and every image request
// recorded and aborted.
async function openWithLinks(page: Page, links: string): Promise<Set<string>> {
  const fx = readFixtures();
  await page.route(`**/api/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`, async route => {
    const response = await route.fetch();
    const walkthrough = (await response.json()) as { content: { text: string }[] };
    walkthrough.content[0].text += ` ${links} [[levels/wasteland|E2E sentinel]]`;
    await route.fulfill({ response, json: walkthrough });
  });
  const seen = new Set<string>();
  await page.route('https://img.stellarbladeguide.com/**', route => {
    seen.add(stored(route.request().url()));
    return route.abort();
  });
  await page.goto(`/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`);
  await page.getByRole('link', { name: 'E2E sentinel', exact: true }).waitFor();
  expect([...seen], 'the page itself asks for no images').toEqual([]);
  return seen;
}

// Hovers the link, waits for `expected`, then hovers the sentinel and waits for its files:
// whatever the first hover warmed was asked for before them, so what has arrived by then is
// exactly what the two hovers warmed.
async function expectWarms(page: Page, seen: Set<string>, name: string, expected: string[]) {
  const sentinel = files((await levelCards(page, 'wasteland')).cards.slice(0, 3));
  await page.getByRole('link', { name, exact: true }).hover();
  await expect.poll(() => missing(seen, expected), `${name} warms what it lands on`).toEqual([]);
  await page.mouse.move(5, 700);
  await page.getByRole('link', { name: 'E2E sentinel', exact: true }).hover();
  await expect.poll(() => missing(seen, sentinel)).toEqual([]);
  expect([...seen].sort(), 'nothing else').toEqual([...new Set([...expected, ...sentinel])].sort());
}

test.describe('the warm a link with an anchor gives', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test("a link to a level page's section warms three cards from its first", async ({ page }) => {
    const { cards, firstOf } = await levelCards(page, 'xion');
    const at = firstOf('Gwen Hair Salon');
    const seen = await openWithLinks(page, '[[levels/xion#gwen-hair-salon|E2E salon]]');
    await expectWarms(page, seen, 'E2E salon', files(cards.slice(at, at + 3)));
  });

  test("a link to a level page's card warms it and the next two", async ({ page }) => {
    const { cards, firstOf } = await levelCards(page, 'xion');
    const at = firstOf('Gwen Hair Salon') + 1;
    const seen = await openWithLinks(page, `[[levels/xion#collectible-${cards[at].id}|E2E card]]`);
    await expectWarms(page, seen, 'E2E card', files(cards.slice(at, at + 3)));
  });

  test("a link to a type page's section warms three cards from its first", async ({ page }) => {
    const { cards, firstOf } = await typeCards(page, 'collectibles/documents');
    const at = firstOf('Xion', 'Gwen Hair Salon');
    const seen = await openWithLinks(page, '[[collectibles/documents#xion-gwen-hair-salon|E2E type section]]');
    await expectWarms(page, seen, 'E2E type section', files(cards.slice(at, at + 3)));
  });

  test("a link to a type page's card warms it and the next two", async ({ page }) => {
    const { cards, firstOf } = await typeCards(page, 'collectibles/documents');
    const at = firstOf('Xion', 'Gwen Hair Salon') + 1;
    const slug = buildSlugMap(cards).get(cards[at].id)!;
    const seen = await openWithLinks(page, `[[collectibles/documents#${slug}|E2E type card]]`);
    await expectWarms(page, seen, 'E2E type card', files(cards.slice(at, at + 3)));
  });

  test("a link whose anchor names nothing warms the level page's top", async ({ page }) => {
    const { cards } = await levelCards(page, 'xion');
    const seen = await openWithLinks(page, '[[levels/xion#e2e-no-such-place|E2E nowhere]]');
    await expectWarms(page, seen, 'E2E nowhere', files(cards.slice(0, 3)));
  });
});
