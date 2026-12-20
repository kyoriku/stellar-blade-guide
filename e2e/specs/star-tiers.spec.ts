import { test, expect, type Locator, type Page } from '@playwright/test';
import { chromeNames } from '../helpers/accessibility';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// A Gear title ends in a three-slot tier. The game's equipment screen shows three slots with the
// unearned ones muted, and the site writes a muted slot as a hollow star, so the tier is carried in
// the text. Wherever a title shows, its tier sits in normal weight after the name: the filled stars in
// the title's own colour, the hollow ones in the muted text colour (text-gray-400), and the title still
// reads as the whole title. A–Z lists a gear's tiers from one filled star to three, then its Mk2's.

const FILLED = '\u2605';
const HOLLOW = '\u2606';
const TIERS = [FILLED + HOLLOW + HOLLOW, FILLED + FILLED + HOLLOW, FILLED + FILLED + FILLED];
const GOLD = TIERS.map((tier) => `Gold Gear ${tier}`);
// NG+'s Mk2 cards, which A–Z lists straight after the base gear.
const GOLD_MK2 = TIERS.map((tier) => `Gold Gear Mk2 ${tier}`);
const GEAR = '/upgrades/gear';

type Look = { text: string; weight: string; colour: string; stars: { text: string; weight: string; colour: string }[] };

// An element's text, weight and colour, and those of each span inside it that holds only stars.
const look = (el: Locator): Promise<Look> => el.evaluate((node) => {
  const style = (e: Element) => getComputedStyle(e);
  const stars = Array.from(node.querySelectorAll('span')).filter((s) => /^[\u2605\u2606]+$/.test(s.textContent ?? ''));
  return {
    text: node.textContent ?? '', weight: style(node).fontWeight, colour: style(node).color,
    stars: stars.map((s) => ({ text: s.textContent ?? '', weight: style(s).fontWeight, colour: style(s).color })),
  };
});

// The site's muted text colour, as this page computes text-gray-400.
const mutedColour = (page: Page): Promise<string> => page.evaluate(() => {
  const probe = document.createElement('span');
  probe.className = 'text-gray-400';
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
});

// The tier in its own spans, in normal weight: the filled stars in the element's colour, then any
// hollow ones in the muted colour.
function expectTier(shown: Look, tier: string, muted: string) {
  const filled = tier.split(HOLLOW).join('');
  const hollow = tier.split(FILLED).join('');
  expect(shown.stars.map((s) => s.text)).toEqual(hollow ? [filled, hollow] : [filled]);
  for (const s of shown.stars) expect(s.weight).toBe('400');
  expect(shown.stars[0].colour).toBe(shown.colour);
  if (hollow) {
    expect(shown.stars[1].colour).toBe(muted);
    expect(muted).not.toBe(shown.colour);
  }
}

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test("a Gear card's heading and caption show its tier after the name, and the heading reads the whole title", async ({ page }) => {
  await page.goto(GEAR);
  const muted = await mutedColour(page);
  for (const [i, title] of GOLD.entries()) {
    const card = page.locator(`#gold-gear-${i + 1}`);
    await card.scrollIntoViewIfNeeded();
    await expect(card.locator('h3')).toBeVisible();
    expect(await chromeNames(page, `#gold-gear-${i + 1} h3`)).toEqual([title]);
    const heading = await look(card.locator('h3'));
    expect(heading.text).toBe(title);
    expect(heading.weight).toBe('600');
    expectTier(heading, TIERS[i], muted);
    // The tile's caption repeats the image's alt, which is the title; it shows once the image loads.
    const caption = card.locator('button p').first();
    await expect(caption).toBeAttached({ timeout: 30_000 });
    const shown = await look(caption);
    expect(shown.text).toBe(title);
    expect(shown.weight).toBe('500');
    expectTier(shown, TIERS[i], muted);
  }
});

test("A–Z lists a gear's tiers from one filled star to three, and Contents shows each tier as the cards do", async ({ page }) => {
  await page.goto(GEAR);
  await page.getByRole('button', { name: 'A–Z', exact: true }).filter({ visible: true }).first().click();
  await expect(page.locator('[data-location-heading]')).toHaveCount(0);
  const names = await chromeNames(page, 'article[id] h2');
  expect(names.filter((name) => name.startsWith('Gold Gear '))).toEqual([...GOLD, ...GOLD_MK2]);
  const muted = await mutedColour(page);
  for (const [i, title] of GOLD.entries()) {
    const link = page.locator(`a[href="#gold-gear-${i + 1}"]`).filter({ visible: true }).first();
    const shown = await look(link.locator('span.flex-1'));
    expect(shown.text).toBe(title);
    expectTier(shown, TIERS[i], muted);
  }
});

test('a search result shows the tier after the name the same way', async ({ page }) => {
  // Stubbed: only the row's rendering is under test, and no Redis key is left behind.
  await page.route('**/api/search/**', (route) => route.fulfill({
    json: {
      query: 'gold gear',
      total: GOLD.length,
      results: GOLD.map((title, i) => ({
        kind: 'upgrades', id: 900001 + i, title, snippet: null, navigation_url: `${GEAR}#gold-gear-${i + 1}`, score: 4,
      })),
    },
  }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Search (Ctrl+K)' }).click();
  await page.getByPlaceholder('Search…').fill('gold gear');
  const panel = page.locator('.animate-drop-in');
  const muted = await mutedColour(page);
  for (const [i, title] of GOLD.entries()) {
    const row = panel.getByRole('option', { name: title, exact: true });
    await expect(row).toBeVisible();
    const shown = await look(row.locator('p').first());
    expect(shown.text).toBe(title);
    expect(shown.weight).toBe('500');
    expectTier(shown, TIERS[i], muted);
  }
});
