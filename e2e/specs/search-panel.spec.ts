import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { defaultFontSize } from '../helpers/font';

// The search panel, beyond where focus goes (search-focus.spec.ts) and what a pick does to
// history (search-history.spec.ts). One describe per behaviour. Every search answers fixed
// results: what's under test is the panel, not the ranking, and no Redis key is left behind.

type Result = { kind: string; title: string; url: string; snippet?: string };

async function stubSearch(page: Page, results: Result[]) {
  await page.route('**/api/search/**', route => route.fulfill({
    json: {
      query: 'e2e',
      total: results.length,
      results: results.map((r, i) => ({ kind: r.kind, id: i + 1, title: r.title, snippet: r.snippet ?? null, navigation_url: r.url, score: 4 })),
    },
  }));
}

// Rows with a snippet, as tall as most real ones.
const rows = (count: number): Result[] => Array.from({ length: count }, (_, i) => ({
  kind: 'level', title: `Row ${i + 1}`, url: `/levels/xion#e2e-row-${i + 1}`, snippet: 'A snippet, as most results have',
}));

const searchButton = (page: Page) => page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true });
const box = (page: Page) => page.getByPlaceholder('Search…');
const panel = (page: Page) => page.locator('.animate-drop-in');
const row = (page: Page, n: number) =>
  panel(page).locator('a').filter({ has: page.getByText(`Row ${n}`, { exact: true }) });
const HIGHLIGHT = /bg-gray-800\/70/;

async function openDesktop(page: Page) {
  await searchButton(page).click();
  await expect(box(page)).toBeFocused();
}

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

// The panel stops short of the window's foot in a short window, following the navbar's height,
// which follows the reader's default font size, so the arrows never highlight a row past it.
test.describe('the results panel in a short window', () => {
  test.use({ viewport: { width: 1280, height: 440 } });

  for (const font of [null, 20]) {
    test(`ends inside the window, and the arrows keep the 12th row whole in view${font ? ` at a ${font}px default font` : ''}`, async ({ page }) => {
      if (font) await defaultFontSize(page, font);
      await stubSearch(page, rows(12));
      await page.goto('/privacy');
      await openDesktop(page);
      await box(page).fill('e2e');
      await expect(row(page, 12)).toBeAttached();
      const inWindow = () => panel(page).evaluate(p => p.getBoundingClientRect().bottom <= window.innerHeight);
      expect(await inWindow(), 'the panel ends inside the window').toBe(true);
      for (let i = 0; i < 12 && !HIGHLIGHT.test(await row(page, 12).getAttribute('class') ?? ''); i++) {
        await page.keyboard.press('ArrowDown');
      }
      await expect(row(page, 12)).toHaveClass(HIGHLIGHT);
      const place = await row(page, 12).evaluate(a => {
        const p = a.closest('.animate-drop-in')!;
        const top = p.getBoundingClientRect().top + p.clientTop;
        const r = a.getBoundingClientRect();
        return { inPanel: r.top >= top && r.bottom <= top + p.clientHeight, inWindow: r.bottom <= window.innerHeight };
      });
      expect(place, 'the 12th row whole in the panel and in the window').toEqual({ inPanel: true, inWindow: true });
    });
  }
});
