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

// The page's own result on an address with a trailing slash, which the router opens as the page,
// replaces its entry in place: the slash and the reader's place stay, and one Back leaves. A card
// picked again there replaces too.
test.describe('a pick on an address with a trailing slash', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const LEVEL = '/levels/eidos-7';
  const CARDS = 'section[id] article[id]';
  const key = (page: Page) => page.evaluate(() => (history.state as { key?: string } | null)?.key);
  const length = (page: Page) => page.evaluate(() => history.length);
  const address = (page: Page) => page.evaluate(() => location.pathname + location.hash);
  const settle = (page: Page) => page.evaluate(() =>
    new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));

  async function pick(page: Page, how: 'click' | 'Enter', title: string) {
    const result = panel(page).locator('a').filter({ has: page.getByText(title, { exact: true }) });
    if (how === 'click') return result.click();
    await expect(result).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(result).toHaveClass(HIGHLIGHT);
    await page.keyboard.press('Enter');
  }

  for (const how of ['click', 'Enter'] as const) {
    test(`the page's own result by ${how} keeps the entry, the place and the slash, and one Back leaves`, async ({ page }) => {
      await stubSearch(page, [{ kind: 'level', title: 'E2E page', url: LEVEL }]);
      await page.goto('/privacy');
      await page.goto(`${LEVEL}/`);
      await page.locator(CARDS).first().waitFor();
      const y = await page.evaluate(() => {
        window.scrollTo(0, Math.min(1500, document.documentElement.scrollHeight - window.innerHeight));
        return window.scrollY;
      });
      expect(y, 'the page scrolls').toBeGreaterThan(300);
      const [keyBefore, lengthBefore] = [await key(page), await length(page)];
      await openDesktop(page);
      await box(page).fill('e2e');
      await pick(page, how, 'E2E page');
      await expect.poll(() => key(page), 'the pick navigated').not.toBe(keyBefore);
      await settle(page);
      expect(await length(page), 'no entry added').toBe(lengthBefore);
      expect(await page.evaluate(() => window.scrollY), 'still where it was').toBe(y);
      expect(await address(page), 'the slash kept').toBe(`${LEVEL}/`);
      await page.goBack();
      await expect(page).toHaveURL(/\/privacy$/);
    });
  }

  test('a card picked again keeps the entry and the slash', async ({ page }) => {
    const res = await page.request.get(`/api${LEVEL}`);
    const locations = (await res.json()) as { collectibles: { id: number }[] }[];
    const card = `collectible-${locations[3].collectibles[0].id}`;
    await stubSearch(page, [{ kind: 'collectibles', title: 'E2E card', url: `${LEVEL}#${card}` }]);
    await page.goto('/privacy');
    await page.goto(`${LEVEL}/#${card}`);
    await page.locator(CARDS).first().waitFor();
    const [keyBefore, lengthBefore] = [await key(page), await length(page)];
    await openDesktop(page);
    await box(page).fill('e2e');
    await pick(page, 'click', 'E2E card');
    await expect.poll(() => key(page), 'the pick navigated').not.toBe(keyBefore);
    await settle(page);
    expect(await length(page), 'no entry added').toBe(lengthBefore);
    expect(await address(page), 'the slash kept').toBe(`${LEVEL}/#${card}`);
  });
});

// Whether the app took each K pressed from here on, read once the press has reached every listener.
async function watchK(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { kTaken: boolean[] };
    w.kTaken = [];
    addEventListener('keydown', e => {
      if (e.key === 'k') setTimeout(() => w.kTaken.push(e.defaultPrevented), 0);
    });
  });
  return () => page.evaluate(() => (window as unknown as { kTaken: boolean[] }).kTaken);
}

// Over the image viewer or a dialog, where the search would open behind it, Ctrl+K and Cmd+K are
// left to the browser and open nothing. Once it has gone they open the search again. The dialog is
// a stand-in for the app's two, the same element opened the same way.
test.describe('Ctrl+K over the image viewer or a dialog', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const VIEWER = '.yarl__portal';
  const surfaces = {
    'the image viewer': {
      open: async (page: Page) => {
        await page.goto('/cosmetics/nano-suits');
        await page.locator('section[id] article[id] button[type="button"]:has(img)').first().click();
        await expect(page.locator(VIEWER)).toBeVisible();
      },
      close: async (page: Page) => {
        await page.keyboard.press('Escape');
        await expect(page.locator(VIEWER)).toHaveCount(0);
      },
    },
    'a dialog': {
      open: async (page: Page) => {
        await page.goto('/privacy');
        await page.evaluate(() => {
          const dialog = document.createElement('dialog');
          dialog.innerHTML = '<p>E2E dialog</p><button type="button">E2E button</button>';
          document.body.append(dialog);
          dialog.showModal();
        });
        await expect(page.getByRole('button', { name: 'E2E button', exact: true })).toBeFocused();
      },
      close: async (page: Page) => {
        await page.evaluate(() => document.querySelector('dialog')!.close());
      },
    },
  };

  for (const [name, surface] of Object.entries(surfaces)) {
    for (const [keyName, key] of [['Ctrl+K', 'Control+k'], ['Cmd+K', 'Meta+k']] as const) {
      test(`${keyName} over ${name} is left to the browser, and opens the search once it has gone`, async ({ page }) => {
        await surface.open(page);
        const taken = await watchK(page);
        await page.keyboard.press(key);
        await expect.poll(taken, 'the press reached the page, and the app left it alone').toEqual([false]);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        await expect(box(page), 'no search behind it').toHaveCount(0);
        // By its label: under the viewer the page is inert, so out of the accessibility tree.
        await expect(page.locator('button[aria-label="Search (Ctrl+K)"]'), 'the search, still closed').toHaveCount(1);
        await surface.close(page);
        await page.keyboard.press(key);
        await expect(box(page)).toBeFocused();
        await expect.poll(taken, 'the app took the second press').toEqual([false, true]);
      });
    }
  }
});

// A press on Search focuses the box within its own click, so on an iPad in landscape, which gets
// the desktop search, one tap raises the keyboard: iOS raises it only for a focus made while the
// tap's events run. A last bubbling click listener on the window sees focus already in the box.
test.describe('the tap that opens the search', () => {
  async function watchClickFocus(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as { focusAtClick: string[] };
      w.focusAtClick = [];
      addEventListener('click', () => {
        const el = document.activeElement;
        w.focusAtClick.push(el instanceof HTMLInputElement ? `input:${el.placeholder}` : el?.tagName ?? 'none');
      });
    });
    return () => page.evaluate(() => (window as unknown as { focusAtClick: string[] }).focusAtClick);
  }

  test.describe('on a desktop', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('a click on Search has focused the box by the end of its click', async ({ page }) => {
      await page.goto('/privacy');
      const seen = await watchClickFocus(page);
      await searchButton(page).click();
      await expect(box(page)).toBeFocused();
      expect(await seen()).toEqual(['input:Search…']);
    });
  });

  test.describe('on an iPad in landscape', () => {
    test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });

    test('a tap on Search has focused the box by the end of its click', async ({ page }) => {
      await page.goto('/privacy');
      const seen = await watchClickFocus(page);
      await searchButton(page).tap();
      await expect(box(page)).toBeFocused();
      expect(await seen()).toEqual(['input:Search…']);
    });
  });
});
