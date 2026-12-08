import { test, expect, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// Level and type pages read as an outline: the page's h1, each "Level · Location" section an h2, and its
// cards a level below. A type page's A–Z list has no sections, so its cards are h2s there. A walkthrough's
// sections are h2s beside Objectives and Rewards, a boss's name an h3 inside its section.

// e2e cannot import the client's JSON constants, so the file is read directly.
const SEO = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', '..', 'client', 'src', 'constants', 'seo.json'), 'utf-8',
));
const LEVEL_PAGES = Object.keys(SEO.levels).map((slug) => `/levels/${slug}`);
const TYPE_PAGES = Object.entries(SEO.types as Record<string, object>)
  .flatMap(([category, types]) => Object.keys(types).map((slug) => `/${category}/${slug}`));
const WALKTHROUGH_LISTS = Object.keys(SEO.walkthroughTypes).map((slug) => `/walkthroughs/${slug}`);

// The headings a screen reader lists, from the page's h1 on: the tags of the section headings and of each
// card's title, and every place the outline goes down by more than one level.
const outline = (page: Page) => page.evaluate(() => {
  const listed = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')]
    .filter((el) => !el.closest('[inert]') && el.getClientRects().length > 0);
  const from = listed.findIndex((el) => el.tagName === 'H1');
  const levels = listed.slice(from).map((el) => Number(el.tagName[1]));
  return {
    h1s: listed.filter((el) => el.tagName === 'H1').length,
    sections: document.querySelectorAll('[data-location-heading]').length,
    sectionTags: [...new Set([...document.querySelectorAll('[data-location-heading]')].map((el) => el.tagName))],
    cardTags: [...new Set([...document.querySelectorAll('article[id]')]
      .map((card) => card.querySelector('h1, h2, h3, h4, h5, h6')?.tagName ?? 'none'))],
    skips: levels.flatMap((level, i) => (i > 0 && level > levels[i - 1] + 1
      ? [`h${levels[i - 1]} then h${level} "${listed[from + i].textContent!.trim().slice(0, 40)}"`] : [])),
  };
});

const open = async (page: Page, url: string) => {
  await page.goto(url);
  await expect(page.locator('section[id] article[id]').first()).toBeVisible();
};

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test('on every level and type page the sections are h2s named as they read, their cards h3s, with no level skipped', async ({ page }) => {
  for (const url of [...LEVEL_PAGES, ...TYPE_PAGES]) {
    await open(page, url);
    const o = await outline(page);
    expect(o.h1s, url).toBe(1);
    expect(o.sections, `${url} has its section headings`).toBeGreaterThan(0);
    expect(o.sectionTags, url).toEqual(['H2']);
    expect(o.cardTags, url).toEqual(['H3']);
    expect(o.skips, url).toEqual([]);
    // A reader hears "Level · Location", or the location alone where it shares its level's name.
    const headings = page.locator('[data-location-heading]');
    for (const [i, text] of (await headings.allInnerTexts()).entries()) {
      await expect(headings.nth(i), url).toHaveRole('heading');
      await expect(headings.nth(i), url).toHaveAccessibleName(text.replace(/\s+/g, ' ').trim());
    }
  }
});

test("a type page's A–Z list has no sections, so its cards are h2s", async ({ page }) => {
  for (const url of TYPE_PAGES) {
    await open(page, url);
    await page.getByRole('button', { name: 'A–Z', exact: true }).filter({ visible: true }).first().click();
    await expect(page.locator('[data-location-heading]')).toHaveCount(0);
    const o = await outline(page);
    expect(o.cardTags, url).toEqual(['H2']);
    expect(o.skips, url).toEqual([]);
  }
});

// From the h1 on, as on level and type pages: each section's first heading, the other headings inside
// sections, and every place the outline goes down by more than one level.
const walkthroughOutline = (page: Page) => page.evaluate(() => {
  const listed = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')]
    .filter((el) => !el.closest('[inert]') && el.getClientRects().length > 0);
  const from = listed.findIndex((el) => el.tagName === 'H1');
  const levels = listed.slice(from).map((el) => Number(el.tagName[1]));
  const sections = [...document.querySelectorAll('div.walkthrough-content[id]')]
    .map((el) => [...el.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => h.tagName));
  return {
    h1s: listed.filter((el) => el.tagName === 'H1').length,
    sections: sections.length,
    titleTags: [...new Set(sections.map((tags) => tags[0] ?? 'none'))],
    innerTags: [...new Set(sections.flatMap((tags) => tags.slice(1)))],
    skips: levels.flatMap((level, i) => (i > 0 && level > levels[i - 1] + 1
      ? [`h${levels[i - 1]} then h${level} "${listed[from + i].textContent!.trim().slice(0, 40)}"`] : [])),
  };
});

test('on every walkthrough page the sections are h2s, a boss\'s name an h3, with no level skipped', async ({ page, context }) => {
  test.setTimeout(300_000);
  let bosses = 0;
  for (const list of WALKTHROUGH_LISTS) {
    // A bucket per category, so a hundred page loads stay inside the content routes' limits.
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.goto(list);
    const links = page.locator(`a[href^="${list}/"]`);
    await expect(links.first()).toBeAttached();
    const urls = [...new Set(await links.evaluateAll((els) => els.map((a) => a.getAttribute('href')!)))];
    for (const url of urls) {
      await page.goto(url);
      await expect(page.locator('div.walkthrough-content[id]').first()).toBeVisible();
      const o = await walkthroughOutline(page);
      expect(o.h1s, url).toBe(1);
      expect(o.sections, `${url} has its sections`).toBeGreaterThan(0);
      expect(o.titleTags, url).toEqual(['H2']);
      expect(o.innerTags, url).toEqual(o.innerTags.length ? ['H3'] : []);
      expect(o.skips, url).toEqual([]);
      bosses += await page.locator('div.walkthrough-content[id] h3').count();
      // Each section's heading is named as it reads.
      const titles = page.locator('div.walkthrough-content[id] h2');
      for (const [i, text] of (await titles.allInnerTexts()).entries()) {
        await expect(titles.nth(i), url).toHaveAccessibleName(text.replace(/\s+/g, ' ').trim());
      }
    }
  }
  expect(bosses, 'some walkthrough names a boss').toBeGreaterThan(0);
});

test("a walkthrough list's cards are h2s under its h1, on a phone and on a desktop", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const list of WALKTHROUGH_LISTS) {
      await page.goto(list);
      const cards = page.locator(`a[href^="${list}/"]`).filter({ visible: true });
      await expect(cards.first()).toBeVisible();
      const o = await page.evaluate((prefix) => {
        const shown = [...document.querySelectorAll(`a[href^="${prefix}/"]`)].filter((a) => a.getClientRects().length > 0);
        const listed = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((el) => el.getClientRects().length > 0);
        return {
          cards: shown.length,
          titleTags: [...new Set(shown.map((a) => a.querySelector('h1, h2, h3, h4, h5, h6')?.tagName ?? 'none'))],
          outline: listed.map((el) => el.tagName),
        };
      }, list);
      expect(o.titleTags, `${list} at ${width}`).toEqual(['H2']);
      expect(o.outline, `${list} at ${width}`).toEqual(['H1', ...Array(o.cards).fill('H2')]);
      // Each card's title is named as it reads.
      const titles = cards.locator('h2');
      for (const [i, text] of (await titles.allInnerTexts()).entries()) {
        await expect(titles.nth(i), `${list} at ${width}`).toHaveAccessibleName(text.trim());
      }
    }
  }
});

