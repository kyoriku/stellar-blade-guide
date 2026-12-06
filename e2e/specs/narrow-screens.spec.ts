import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser } from '../helpers/auth';
import { readFixtures } from '../helpers/db';

// No page scrolls sideways on a 320px phone. The container draws the site's font stack in DejaVu
// Sans, wider than San Francisco and Roboto, so a page that fits here fits there.

// e2e cannot import the client's JSON constants, so the file is read directly.
const SEO = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', '..', 'client', 'src', 'constants', 'seo.json'), 'utf-8',
));
const LEVEL_PAGES = Object.keys(SEO.levels).map((slug) => `/levels/${slug}`);
const TYPE_PAGES = Object.entries(SEO.types as Record<string, object>)
  .flatMap(([category, types]) => Object.keys(types).map((slug) => `/${category}/${slug}`));
// The pages that head their sections with SectionHeader, and every other page that isn't a level,
// type or walkthrough page: the home page, the index pages, the walkthrough lists, the sign-in
// pages and the 404 page.
const SECTION_HEADER_PAGES = ['/privacy', '/terms', '/disclaimer', '/blood-rain'];
const OTHER_PAGES = [
  '/',
  ...Object.keys(SEO.index),
  ...Object.keys(SEO.walkthroughTypes).map((slug) => `/walkthroughs/${slug}`),
  '/login', '/register', '/forgot-password', '/no-such-page',
];

// How far the page scrolls sideways, and what sticks out past the right edge (fixed boxes and
// anything inside a clipping box can't widen the page, so they're left out).
const sideways = (page: Page) => page.evaluate(() => {
  const root = document.documentElement;
  const edge = root.clientWidth;
  const out = (el: Element) => el.getBoundingClientRect().right > edge + 0.5;
  const held = (el: Element) => {
    for (let a: Element | null = el; a && a !== root; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.position === 'fixed' || (a !== el && a !== document.body && s.overflowX !== 'visible')) return true;
    }
    return false;
  };
  const culprits = [...document.body.querySelectorAll('*')]
    .filter((el) => out(el) && !out(el.parentElement!) && !held(el))
    .map((el) => `${el.tagName.toLowerCase()} "${el.textContent!.trim().slice(0, 60)}"`);
  return { by: root.scrollWidth - edge, culprits: culprits.join(', ') };
});

const open = async (page: Page, url: string) => {
  await page.goto(url);
  await expect(page.locator('section[id] article[id]').first()).toBeVisible();
};

test.describe('collectible pages at 320px', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  for (const url of LEVEL_PAGES) {
    test(`${url} doesn't scroll sideways`, async ({ page }) => {
      await open(page, url);
      const { by, culprits } = await sideways(page);
      expect(by, `past the edge: ${culprits}`).toBe(0);
    });
  }

  for (const url of TYPE_PAGES) {
    test(`${url} doesn't scroll sideways, grouped or A–Z`, async ({ page }) => {
      await open(page, url);
      const grouped = await sideways(page);
      expect(grouped.by, `past the edge: ${grouped.culprits}`).toBe(0);

      // A–Z swaps the headings for a place line on each card.
      const az = page.getByRole('button', { name: 'A–Z', exact: true });
      await az.click();
      await expect(az).toHaveAttribute('aria-pressed', 'true');
      const sorted = await sideways(page);
      expect(sorted.by, `past the edge in A–Z: ${sorted.culprits}`).toBe(0);
    });
  }

  test('the A–Z label stays on one line beside the cycle pills', async ({ page }) => {
    await open(page, '/cosmetics/nano-suits');
    const lines = await page.getByRole('button', { name: 'A–Z', exact: true }).evaluate((button) => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines).toBe(1);
  });
});

// A page with no cards, open once its h1 shows and nothing more is loading.
const openPage = async (page: Page, url: string) => {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
};

// How many lines an element's text runs to.
const lineCount = (heading: Locator) => heading.evaluate((el) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
});

// SectionHeader's headings (each row is a jump target) whose text runs past their row.
const spilling = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.scroll-anchor h2')]
  .filter((h2) => {
    const range = document.createRange();
    range.selectNodeContents(h2);
    return range.getBoundingClientRect().right > h2.closest('.scroll-anchor')!.getBoundingClientRect().right + 0.5;
  })
  .map((h2) => h2.textContent!.trim()));

test.describe('other pages at 320px', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  for (const url of SECTION_HEADER_PAGES) {
    test(`${url} doesn't scroll sideways, and no heading runs past its row`, async ({ page }) => {
      await openPage(page, url);
      const { by, culprits } = await sideways(page);
      expect(by, `past the edge: ${culprits}`).toBe(0);
      expect(await spilling(page), 'headings past their row').toEqual([]);
    });
  }

  for (const url of OTHER_PAGES) {
    test(`${url} doesn't scroll sideways`, async ({ page }) => {
      await openPage(page, url);
      const { by, culprits } = await sideways(page);
      expect(by, `past the edge: ${culprits}`).toBe(0);
    });
  }

  test('a heading that fits stays on one line', async ({ page }) => {
    await openPage(page, '/terms');
    expect(await lineCount(page.getByRole('heading', { name: 'Service Description', exact: true }))).toBe(1);
    await page.setViewportSize({ width: 390, height: 640 });
    await openPage(page, '/disclaimer');
    expect(await lineCount(page.getByRole('heading', { name: 'Unofficial Fan-Made Guide', exact: true }))).toBe(1);
  });

  test('a heading too wide for its row wraps into even lines', async ({ page }) => {
    await openPage(page, '/privacy');
    const widths = await page.getByRole('heading', { name: 'International Users & Children', exact: true })
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = new Map<number, number>();
        for (const r of range.getClientRects()) lines.set(Math.round(r.top), (lines.get(Math.round(r.top)) ?? 0) + r.width);
        return [...lines.values()];
      });
    expect(widths, 'two lines').toHaveLength(2);
    expect(Math.min(...widths) / Math.max(...widths), 'the shorter line against the longer').toBeGreaterThan(0.6);
  });

  test('Settings and Progress, signed in, don\'t scroll sideways', async ({ page, context }) => {
    const ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    const user = makeUser(readFixtures().token, 'narrow');
    await apiRegister(page, user, ip);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    try {
      for (const url of ['/settings', '/progress']) {
        await openPage(page, url);
        await expect(page).toHaveURL(new RegExp(`${url}$`));
        const { by, culprits } = await sideways(page);
        expect(by, `${url} past the edge: ${culprits}`).toBe(0);
      }
    } finally {
      await apiDeleteUser(page, user, ip);
    }
  });
});
