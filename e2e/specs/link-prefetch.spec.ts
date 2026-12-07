import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { readFixtures } from '../helpers/db';
import { buildSlugMap } from '../../client/src/utils/slugify';

// A hover on a link in seed text or a search result warms the page's data and the images of
// what the link lands on (usePrefetch): three cards from the section, level, or card its anchor
// names on a level or type page, three sections with images from a walkthrough's section on, or
// the page's top when it names nothing, since the page then opens there. The links sit on the
// fixture walkthrough, which shows no images, so every image request is a warm. What each warms
// is worked out here from the page's own data, not by the client's resolver.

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

// The files of the first three sections with images from a walkthrough's section `title` on.
async function sectionFiles(page: Page, path: string, title: string): Promise<string[]> {
  const res = await page.request.get(`/api/walkthroughs/${path}`);
  expect(res.status()).toBe(200);
  const { content } = (await res.json()) as { content: { section_title?: string; images: { url: string }[] }[] };
  const at = content.findIndex(section => section.section_title === title);
  expect(at, `${path} has ${title}, past its first three sections`).toBeGreaterThan(2);
  return content.slice(at).filter(section => section.images.length > 0).slice(0, 3)
    .flatMap(section => section.images.map(image => image.url));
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

// Hovers the link (or runs `hover`), waits for `expected`, then hovers the sentinel and waits
// for its files: whatever the first hover warmed was asked for before them, so what has arrived
// by then is exactly what the two hovers warmed.
async function expectWarms(page: Page, seen: Set<string>, name: string, expected: string[],
  hover = () => page.getByRole('link', { name, exact: true }).hover()) {
  const sentinel = files((await levelCards(page, 'wasteland')).cards.slice(0, 3));
  await hover();
  await expect.poll(() => missing(seen, expected), `${name} warms what it lands on`).toEqual([]);
  await page.keyboard.press('Escape');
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

  test("a link to a walkthrough's section warms it and the next two with images", async ({ page }) => {
    const expected = await sectionFiles(page, 'fishing/all-fish', 'Halibut');
    const seen = await openWithLinks(page, '[[walkthroughs/fishing/all-fish#halibut|E2E halibut]]');
    await expectWarms(page, seen, 'E2E halibut', expected);
  });

  test("a search result for a walkthrough's section warms it and the next two with images", async ({ page }) => {
    const expected = await sectionFiles(page, 'fishing/all-fish', 'Halibut');
    await page.route('**/api/search/**', route => route.fulfill({
      json: { query: 'e2e', total: 1, results: [{ kind: 'walkthrough', id: -502017, title: 'Halibut', snippet: null,
        navigation_url: '/walkthroughs/fishing/all-fish#halibut', score: 4 }] },
    }));
    const seen = await openWithLinks(page, '');
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder('Search…').fill('e2e');
    const row = page.locator('.animate-drop-in a').first();
    await expect(row).toBeVisible();
    await expectWarms(page, seen, 'the Halibut result', expected, () => row.hover());
  });
});

// A search result the keyboard rests on warms as a hovered one does: the arrow keys in the bar's
// box or the phone menu's. It waits until the keyboard has rested on
// the result a moment, so held keys warm only the result they stop on. The page's clock holds
// that wait, so a test can pass one result and rest on the next. The bar's first row, highlighted
// as its list shows, warms only once the list has stayed put, which the arrow keys come before.
const KEYBOARD_RESULTS = {
  query: 'e2e',
  total: 2,
  results: [
    { kind: 'walkthrough', id: -502017, title: 'Halibut', snippet: null,
      navigation_url: '/walkthroughs/fishing/all-fish#halibut', score: 4 },
    { kind: 'level', id: 3, title: 'Xion', snippet: null, navigation_url: '/levels/xion', score: 4 },
  ],
};

// Both results shown, then the page's clock held from there.
async function holdOnResults(page: Page, rows: Locator) {
  await expect(rows).toHaveCount(2);
  await page.clock.pauseAt(Date.now() + 1000);
}

test.describe('the warm a search result gives from the keyboard', () => {
  test.beforeEach(async ({ page, context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.route('**/api/search/**', route => route.fulfill({ json: KEYBOARD_RESULTS }));
  });

  test('the arrow keys warm the result they rest on, not one they pass', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const xion = files((await levelCards(page, 'xion')).cards.slice(0, 3));
    await page.clock.install();
    const seen = await openWithLinks(page, '');
    await page.mouse.move(5, 700);
    await page.keyboard.press('Control+k');
    // Held from before the list lands, so the first row's own warm can't come first.
    await page.clock.pauseAt(Date.now() + 1000);
    await page.getByPlaceholder('Search…').fill('e2e');
    const rows = page.locator('.animate-drop-in a');
    await page.clock.runFor(300);
    await expect.poll(async () => { await page.clock.runFor(1); return rows.count(); }).toBe(2);
    await expect(rows.nth(0)).toHaveAttribute('data-active', 'true');
    await expectWarms(page, seen, 'the Xion result', xion, async () => {
      await page.keyboard.press('ArrowDown');
      await expect(rows.nth(1)).toHaveAttribute('data-active', 'true');
      await page.clock.runFor(100);
      await page.keyboard.press('ArrowUp');
      await expect(rows.nth(0)).toHaveAttribute('data-active', 'true');
      await page.clock.runFor(100);
      await page.keyboard.press('ArrowDown');
      await expect(rows.nth(1)).toHaveAttribute('data-active', 'true');
      await page.clock.runFor(150);
    });
  });

  test('the arrow keys in the phone menu warm the result they rest on, not one they pass', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const xion = files((await levelCards(page, 'xion')).cards.slice(0, 3));
    await page.clock.install();
    const seen = await openWithLinks(page, '');
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    await page.locator('#mobile-menu input[name="text"]').fill('e2e');
    const rows = page.locator('#mobile-menu').getByRole('option');
    await holdOnResults(page, rows);
    await expectWarms(page, seen, 'the Xion result', xion, async () => {
      await page.keyboard.press('ArrowDown');
      await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
      await page.clock.runFor(100);
      await page.keyboard.press('ArrowUp');
      await expect(rows.nth(0)).toHaveAttribute('aria-selected', 'true');
      await page.clock.runFor(100);
      await page.keyboard.press('ArrowDown');
      await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
      await page.clock.runFor(150);
    });
  });
});
