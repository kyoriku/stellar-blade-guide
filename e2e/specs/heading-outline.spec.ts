import { test, expect, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// Level and type pages read as an outline: the page's h1, each "Level · Location" section an h2, and its
// cards a level below. A type page's A–Z list has no sections, so its cards are h2s there.

// e2e cannot import the client's JSON constants, so the file is read directly.
const SEO = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', '..', 'client', 'src', 'constants', 'seo.json'), 'utf-8',
));
const LEVEL_PAGES = Object.keys(SEO.levels).map((slug) => `/levels/${slug}`);
const TYPE_PAGES = Object.entries(SEO.types as Record<string, object>)
  .flatMap(([category, types]) => Object.keys(types).map((slug) => `/${category}/${slug}`));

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
