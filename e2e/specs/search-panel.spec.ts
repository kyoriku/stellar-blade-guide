import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { defaultFontSize } from '../helpers/font';
import { SERVER_ERROR_MESSAGE } from '../../client/src/constants/errorCopy';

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

const drawer = (page: Page) => page.locator('#mobile-menu');
const phoneBox = (page: Page) => drawer(page).locator('input[name="text"]');
const menuButton = (page: Page) => page.getByRole('button', { name: 'Toggle menu', exact: true });
const phoneRow = (page: Page, n: number) =>
  drawer(page).locator('a').filter({ has: page.getByText(`Row ${n}`, { exact: true }) });

async function openPhone(page: Page) {
  await menuButton(page).click();
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true');
}

// React runs a render's effects in a task of its own, off the page's clock: two hops of a message
// channel come after it.
const flush = (page: Page) => page.evaluate(() => new Promise<void>(done => {
  const hop = (then: () => void) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => then();
    channel.port2.postMessage(0);
  };
  hop(() => hop(done));
}));

// With the page's clock held: the 300 ms debounce, then a millisecond at a time until `first`
// shows, so the list lands at a known time.
async function land(page: Page, first: Locator) {
  await flush(page);
  await page.clock.runFor(300);
  await expect.poll(async () => { await page.clock.runFor(1); return first.isVisible(); }).toBe(true);
  await flush(page);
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

// A new list shows its first row highlighted, so Enter opens it, in the bar's search and the
// phone menu's; Up from the first row leaves none highlighted, and Enter then does nothing: no
// page opens, the page doesn't reload, and the box keeps its text. Enter goes through each box's
// form, whose buttons are plain buttons, so Enter never presses Clear search.
test.describe('the first row and Enter', () => {
  const marked = (page: Page) => page.evaluate(() => (window as unknown as { e2eMark?: boolean }).e2eMark === true);
  const mark = (page: Page) => page.evaluate(() => { (window as unknown as { e2eMark: boolean }).e2eMark = true; });

  test.describe('in the bar', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('a new list shows its first row highlighted, and Enter opens it', async ({ page }) => {
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await openDesktop(page);
      await box(page).fill('e2e');
      await expect(row(page, 1)).toHaveClass(HIGHLIGHT);
      await expect(row(page, 2)).not.toHaveClass(HIGHLIGHT);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/levels\/xion#e2e-row-1$/);
      await expect(box(page)).toHaveCount(0);
    });

    test('Up from the first row leaves none highlighted, and Enter then does nothing', async ({ page }) => {
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await mark(page);
      await openDesktop(page);
      await box(page).fill('e2e');
      await expect(row(page, 1)).toHaveClass(HIGHLIGHT);
      await page.keyboard.press('ArrowUp');
      await expect(panel(page).locator('a[data-active]')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await flush(page);
      await expect(box(page)).toHaveValue('e2e');
      await expect(box(page)).toBeFocused();
      expect(await marked(page), 'the page did not reload').toBe(true);
      expect(page.url(), 'nothing opened').toMatch(/\/privacy$/);
    });
  });

  test.describe('in the phone menu', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('a new list shows its first row highlighted, and Enter opens it', async ({ page }) => {
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await openPhone(page);
      await phoneBox(page).fill('e2e');
      await expect(phoneRow(page, 1)).toHaveClass(HIGHLIGHT);
      await expect(phoneRow(page, 2)).not.toHaveClass(HIGHLIGHT);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/levels\/xion#e2e-row-1$/);
      await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');
    });

    test('Up from the first row leaves none highlighted, and Enter then does nothing', async ({ page }) => {
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await mark(page);
      await openPhone(page);
      await phoneBox(page).fill('e2e');
      await expect(phoneRow(page, 1)).toHaveClass(HIGHLIGHT);
      await page.keyboard.press('ArrowUp');
      await expect(drawer(page).locator('a[data-active]')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await flush(page);
      await expect(phoneBox(page)).toHaveValue('e2e');
      await expect(phoneBox(page)).toBeFocused();
      await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true');
      expect(await marked(page), 'the page did not reload').toBe(true);
      expect(page.url(), 'nothing opened').toMatch(/\/privacy$/);
    });
  });

  test.describe('both boxes', () => {
    for (const [where, viewport, open, input] of [
      ['the bar', { width: 1280, height: 800 }, openDesktop, box],
      ['the phone menu', { width: 390, height: 844 }, openPhone, phoneBox],
    ] as const) {
      test(`the box in ${where} asks for a Search key and no corrections, in a form of plain buttons`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await stubSearch(page, rows(3));
        await page.goto('/privacy');
        await open(page);
        await input(page).fill('e2e');
        await expect(input(page)).toHaveAttribute('enterkeyhint', 'search');
        await expect(input(page)).toHaveAttribute('autocomplete', 'off');
        await expect(input(page)).toHaveAttribute('autocorrect', 'off');
        await expect(input(page)).toHaveAttribute('spellcheck', 'false');
        expect(await input(page).evaluate((el: HTMLInputElement) => ({
          form: !!el.form,
          buttons: el.form?.querySelectorAll('button').length ?? 0,
          plain: el.form?.querySelectorAll('button[type="button"]').length ?? 0,
        })), 'in a form whose one button is a plain button').toEqual({ form: true, buttons: 1, plain: 1 });
      });
    }
  });
});

// Enter waits for the list it would open: while the next list is still to come (typed over, the
// debounce held on the page's clock), it opens nothing and the search stays open. The new list
// then shows its first row highlighted, and still nothing has opened.
test.describe('Enter while the next list is pending', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('opens nothing, and the new list shows its first row highlighted', async ({ page }) => {
    await stubSearch(page, rows(3));
    await page.clock.install();
    await page.goto('/privacy');
    await openDesktop(page);
    await box(page).fill('e2e');
    await expect(row(page, 1)).toHaveClass(HIGHLIGHT);
    await page.clock.pauseAt(Date.now() + 1000);
    await page.keyboard.type('x');
    await page.keyboard.press('Enter');
    await flush(page);
    expect(page.url(), 'nothing opened').toMatch(/\/privacy$/);
    await expect(box(page)).toHaveValue('e2ex');
    await land(page, row(page, 1));
    await expect(row(page, 1)).toHaveClass(HIGHLIGHT);
    expect(page.url(), 'still nothing opened').toMatch(/\/privacy$/);
    await expect(box(page)).toBeFocused();
  });
});

// The bar's first row warms as a hover would once its list has stayed put 600 ms, so Enter opens
// a page already on its way; a list typed past warms nothing. The phone menu's warms nothing by
// itself. Each warm asks for the level's data, which nothing else on the page does.
test.describe("the first row's warm", () => {
  const RESULTS: Result[] = [
    { kind: 'level', title: 'Xion', url: '/levels/xion' },
    { kind: 'level', title: 'Eidos 7', url: '/levels/eidos-7' },
  ];

  async function record(page: Page) {
    const asked: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/levels/')) asked.push(pathname);
    });
    await page.route('https://img.stellarbladeguide.com/**', route => route.abort());
    return asked;
  }

  test.describe('in the bar', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('comes 600 ms after its list lands, and a list typed past warms nothing', async ({ page }) => {
      await stubSearch(page, RESULTS);
      const asked = await record(page);
      await page.clock.install();
      await page.goto('/privacy');
      await page.mouse.move(5, 700);
      await openDesktop(page);
      await page.clock.pauseAt(Date.now() + 1000);
      await box(page).fill('e2e');
      const xion = panel(page).locator('a').filter({ has: page.getByText('Xion', { exact: true }) });
      await land(page, xion);
      await page.clock.runFor(300);
      await page.keyboard.type('x');
      await land(page, xion);
      await page.clock.runFor(599);
      await flush(page);
      expect(asked, 'nothing warmed 599 ms after the list landed, nor for the list typed past').toEqual([]);
      await expect.poll(async () => { await page.clock.runFor(1); return asked; }).toEqual(['/api/levels/xion']);
    });
  });

  test.describe('in the phone menu', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('never comes by itself', async ({ page }) => {
      await stubSearch(page, RESULTS);
      const asked = await record(page);
      await page.clock.install();
      await page.goto('/privacy');
      await openPhone(page);
      await page.clock.pauseAt(Date.now() + 1000);
      await phoneBox(page).fill('e2e');
      await land(page, drawer(page).locator('a').filter({ has: page.getByText('Xion', { exact: true }) }));
      for (let i = 0; i < 4; i++) {
        await page.clock.runFor(500);
        await flush(page);
      }
      await page.clock.runFor(1);
      await flush(page);
      expect(asked, 'nothing warmed by 2 s').toEqual([]);
    });
  });
});

// Each box is a combobox over its results' listbox. A new list shows its first option selected,
// with no active descendant, so nothing reads out while typing; the arrow keys set the active
// descendant to the option they reach. Tab goes from the box to Clear search, then out.
test.describe('the combobox', () => {
  for (const [where, viewport, open, input, scope] of [
    ['the bar', { width: 1280, height: 800 }, openDesktop, box, panel],
    ['the phone menu', { width: 390, height: 844 }, openPhone, phoneBox, drawer],
  ] as const) {
    test(`the box in ${where} is a combobox over its listbox, whose active option the arrow keys set`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await open(page);
      const combobox = page.getByRole('combobox', { name: 'Search', exact: true });
      await expect(combobox).toBeVisible();
      await expect(combobox).toHaveAttribute('aria-expanded', 'false');
      await expect(combobox).not.toHaveAttribute('aria-controls');
      await input(page).fill('e2e');
      const listbox = scope(page).getByRole('listbox', { name: 'Search results', exact: true });
      const options = listbox.getByRole('option');
      await expect(options).toHaveCount(3);
      await expect(combobox).toHaveAttribute('aria-expanded', 'true');
      await expect(combobox).toHaveAttribute('aria-controls', (await listbox.getAttribute('id'))!);
      await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
      await expect(options.nth(1)).toHaveAttribute('aria-selected', 'false');
      await expect(combobox).not.toHaveAttribute('aria-activedescendant');
      await page.keyboard.press('ArrowDown');
      await expect(combobox).toHaveAttribute('aria-activedescendant', (await options.nth(1).getAttribute('id'))!);
      await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
      await expect(options.nth(0)).toHaveAttribute('aria-selected', 'false');
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Clear search', exact: true })).toBeFocused();
    });
  }

  test.describe('typing', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('through three lists sets no active descendant, and the first ArrowDown sets the second option', async ({ page }) => {
      await stubSearch(page, rows(3));
      await page.clock.install();
      await page.goto('/privacy');
      await openDesktop(page);
      await box(page).evaluate(el => {
        const w = window as unknown as { activeLog: (string | null)[] };
        w.activeLog = [];
        new MutationObserver(() => w.activeLog.push(el.getAttribute('aria-activedescendant')))
          .observe(el, { attributes: true, attributeFilter: ['aria-activedescendant'] });
      });
      await page.clock.pauseAt(Date.now() + 1000);
      for (const key of ['e', '2', 'x']) {
        await page.keyboard.type(key);
        if (key !== 'e') await land(page, row(page, 1));
      }
      const activeLog = () => page.evaluate(() => (window as unknown as { activeLog: (string | null)[] }).activeLog);
      expect(await activeLog(), 'no active descendant set by three lists').toEqual([]);
      const option = (n: number) => panel(page).getByRole('option').nth(n);
      await expect(option(0)).toHaveAttribute('aria-selected', 'true');
      await expect(option(0)).toHaveClass(HIGHLIGHT);
      await page.keyboard.press('ArrowDown');
      expect(await activeLog()).toEqual([await option(1).getAttribute('id')]);
    });

    test('Tab from Clear search leaves the search, focusing neither the panel nor an option', async ({ page }) => {
      // Enough rows that the panel scrolls: a scroll box with nothing to focus is what becomes a
      // Tab stop.
      await stubSearch(page, rows(12));
      await page.goto('/privacy');
      await openDesktop(page);
      await box(page).fill('e2e');
      await expect(row(page, 12)).toBeAttached();
      expect(await panel(page).evaluate(p => p.scrollHeight > p.clientHeight), 'the panel scrolls').toBe(true);
      await page.evaluate(() => {
        const w = window as unknown as { focusLog: string[] };
        w.focusLog = [];
        document.addEventListener('focusin', e => {
          const el = e.target as HTMLElement;
          w.focusLog.push(el.getAttribute('aria-label') ?? el.getAttribute('role') ?? el.className.split(' ')[0] ?? el.tagName);
        }, true);
      });
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeFocused();
      await expect(box(page)).toHaveCount(0);
      expect(await page.evaluate(() => (window as unknown as { focusLog: string[] }).focusLog), 'Clear search, then out')
        .toEqual(['Clear search', expect.not.stringMatching(/^(option|animate-drop-in)$/)]);
    });
  });
});

// Once a list has stayed put 600 ms, a polite status reads out its count, naming the first row,
// which Enter opens: in the bar "Enter opens …", in the phone menu, whose key may say Go or Search,
// "The first is …". No results and a failure read out the panel's own sentence. The arrow keys
// clear it, since each option they reach is read out instead; a list typed past says nothing, and
// so does a closed search.
test.describe('the count read out', () => {
  const desktopStatus = (page: Page) => panel(page).locator('xpath=following-sibling::p[@aria-live="polite" and @aria-atomic="true"]');
  const phoneStatus = (page: Page) => drawer(page).locator('p[aria-live="polite"][aria-atomic="true"]');

  test.describe('in the bar', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    for (const [what, results, status] of [
      ['twelve results', rows(12), '12 results found. Enter opens Row 1.'],
      ['one result', rows(1), '1 result found. Enter opens Row 1.'],
      ['no results', [], 'No results for \u201ce2e\u201d'],
    ] as const) {
      test(`${what} read out "${status}", cleared by the arrow keys`, async ({ page }) => {
        await stubSearch(page, [...results]);
        await page.goto('/privacy');
        await openDesktop(page);
        await box(page).fill('e2e ');
        await expect(desktopStatus(page)).toHaveText(status);
        if (!results.length) return;
        await page.keyboard.press('ArrowDown');
        await expect(desktopStatus(page)).toHaveText('');
      });
    }

    test("a failure reads out the panel's sentence", async ({ page }) => {
      await page.route('**/api/search/**', route => route.fulfill({ status: 500, json: { detail: 'e2e' } }));
      await page.goto('/privacy');
      await openDesktop(page);
      await box(page).fill('e2e');
      await expect(panel(page).getByText(SERVER_ERROR_MESSAGE, { exact: true })).toBeVisible();
      await expect(desktopStatus(page)).toHaveText(SERVER_ERROR_MESSAGE);
    });

    test('typing through lists reads out only the last, and a closed search says nothing', async ({ page }) => {
      await page.addInitScript(() => {
        const w = window as unknown as { readOut: string[] };
        w.readOut = [];
        new MutationObserver(() => {
          for (const el of document.querySelectorAll('nav p[aria-live="polite"]')) {
            const text = el.textContent ?? '';
            if (text && el.getAttribute('data-e2e-read') !== text) w.readOut.push(text);
            el.setAttribute('data-e2e-read', text);
          }
        }).observe(document, { subtree: true, childList: true, characterData: true });
      });
      await stubSearch(page, rows(12));
      await page.clock.install();
      await page.goto('/privacy');
      await openDesktop(page);
      await page.clock.pauseAt(Date.now() + 1000);
      await box(page).fill('e2e');
      await land(page, row(page, 1));
      await page.clock.runFor(300);
      await page.keyboard.type('x');
      await land(page, row(page, 1));
      await page.clock.runFor(600);
      await flush(page);
      const readOut = () => page.evaluate(() => (window as unknown as { readOut: string[] }).readOut);
      expect(await readOut(), 'the last list, once').toEqual(['12 results found. Enter opens Row 1.']);
      await page.keyboard.press('Escape');
      await expect(box(page)).toHaveCount(0);
      await page.clock.runFor(1000);
      await flush(page);
      expect(await readOut(), 'nothing once closed').toEqual(['12 results found. Enter opens Row 1.']);
    });
  });

  test.describe('in the phone menu', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('twelve results read out "12 results found. The first is Row 1.", and a closed menu says nothing', async ({ page }) => {
      await stubSearch(page, rows(12));
      await page.goto('/privacy');
      await openPhone(page);
      await phoneBox(page).fill('e2e');
      await expect(phoneStatus(page)).toHaveText('12 results found. The first is Row 1.');
      await menuButton(page).click();
      await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');
      await expect(phoneStatus(page)).toHaveText('');
      // Reopened with its query left in, it reads the list out again, and the arrow keys clear it.
      await openPhone(page);
      await expect(phoneBox(page)).toHaveValue('e2e');
      await expect(phoneStatus(page)).toHaveText('12 results found. The first is Row 1.');
      await phoneBox(page).focus();
      await page.keyboard.press('ArrowDown');
      await expect(phoneStatus(page)).toHaveText('');
    });
  });
});

// A key an input method is using never reaches the search: Chrome sends the keys of a
// composition marked composing, and Safari sends the Enter or Escape that ends one after it, as
// keyCode 229 (replayed here in Chromium). Such a key moves no highlight, opens nothing and closes
// nothing, in the bar and the phone menu alike. Android's Go comes as Enter with keyCode 13 and
// the word still composing, and opens the first row through the form all the same.
test.describe('keys an input method is using', () => {
  for (const [where, viewport, open, input, isOpen] of [
    ['the bar', { width: 1280, height: 800 }, openDesktop, box,
      (page: Page) => box(page).count().then(n => n === 1)],
    ['the phone menu', { width: 390, height: 844 }, openPhone, phoneBox,
      (page: Page) => menuButton(page).getAttribute('aria-expanded').then(v => v === 'true')],
  ] as const) {
    const scope = where === 'the bar' ? panel : drawer;
    const firstRow = (page: Page) => scope(page).locator('a').filter({ has: page.getByText('Row 1', { exact: true }) });
    // The composition is in the box's value, so it brings a list of its own: the keys wait for it.
    const nextList = (page: Page) => page.waitForRequest(r => r.url().includes('/api/search/') && decodeURIComponent(r.url()).includes('\u306e'));
    async function nothingMoved(page: Page) {
      await flush(page);
      expect(await page.evaluate(() => location.pathname), 'nothing opened').toBe('/privacy');
      expect(await isOpen(page), 'still open').toBe(true);
      await expect(scope(page).locator('a[data-active]'), 'the first row still highlighted').toHaveText(/^Row 1/);
    }

    async function ready(page: Page) {
      await page.setViewportSize(viewport);
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await open(page);
      await input(page).fill('e2e');
      await expect(firstRow(page)).toHaveClass(HIGHLIGHT);
      return page.context().newCDPSession(page);
    }

    const key = (cdp: Awaited<ReturnType<typeof ready>>, name: string, keyCode: number) =>
      cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
        .then(() => cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: keyCode }));

    test(`in ${where}, keys during a composition move nothing and open nothing`, async ({ page }) => {
      const cdp = await ready(page);
      const listed = nextList(page);
      await cdp.send('Input.imeSetComposition', { text: '\u306e', selectionStart: 1, selectionEnd: 1 });
      await listed;
      await expect(firstRow(page)).toHaveClass(HIGHLIGHT);
      // Chrome's shape, keyCode 229 and composing, and a key marked composing whatever its code.
      await key(cdp, 'ArrowDown', 229);
      await page.keyboard.press('ArrowDown');
      await key(cdp, 'Enter', 229);
      await key(cdp, 'Process', 229);
      await nothingMoved(page);
    });

    test(`in ${where}, the keys that end a composition, as Safari sends them, move nothing, open nothing and close nothing`, async ({ page }) => {
      const cdp = await ready(page);
      const listed = nextList(page);
      await cdp.send('Input.imeSetComposition', { text: '\u306e', selectionStart: 1, selectionEnd: 1 });
      await cdp.send('Input.insertText', { text: '\u306e' });
      await expect(input(page)).toHaveValue('e2e\u306e');
      await listed;
      await expect(firstRow(page)).toHaveClass(HIGHLIGHT);
      await key(cdp, 'ArrowDown', 229);
      await key(cdp, 'Enter', 229);
      await key(cdp, 'Escape', 229);
      await nothingMoved(page);
    });

    test(`in ${where}, Android's Go over a word still composing opens the first row`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await open(page);
      await input(page).focus();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', { text: 'e2e', selectionStart: 3, selectionEnd: 3 });
      await expect(firstRow(page)).toHaveClass(HIGHLIGHT);
      await input(page).evaluate(el => {
        const w = window as unknown as { goKeys: string[] };
        w.goKeys = [];
        el.addEventListener('keydown', e => w.goKeys.push(`${e.key} ${e.keyCode} composing=${e.isComposing}`));
      });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await expect(page).toHaveURL(/\/levels\/xion#e2e-row-1$/);
      expect(await page.evaluate(() => (window as unknown as { goKeys: string[] }).goKeys), "Go's shape").toEqual(['Enter 13 composing=true']);
    });
  }
});

// Enter with Ctrl, Shift or Cmd gives the highlighted row's link the click those keys would, for
// the browser to open as it chooses (a new tab or window), with target="_blank" for that one click,
// since WebKit drops the keys from a script's click. This tab stays, and so does the search, with
// its text and focus in the box. A last listener sees the click as the browser would, then cancels
// it, so no tab opens.
test.describe('Enter with a modifier', () => {
  async function watchClicks(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as { clicks: object[] };
      w.clicks = [];
      addEventListener('click', e => {
        const a = (e.target as Element).closest('a');
        w.clicks.push({
          href: a?.getAttribute('href'), target: a?.getAttribute('target'), prevented: e.defaultPrevented,
          ctrl: e.ctrlKey, shift: e.shiftKey, meta: e.metaKey, alt: e.altKey,
        });
        e.preventDefault();
      });
    });
    return () => page.evaluate(() => (window as unknown as { clicks: object[] }).clicks);
  }

  const cases = [
    ['Ctrl', 'Control+Enter', { ctrl: true, shift: false, meta: false, alt: false }],
    ['Shift', 'Shift+Enter', { ctrl: false, shift: true, meta: false, alt: false }],
    ['Ctrl+Shift', 'Control+Shift+Enter', { ctrl: true, shift: true, meta: false, alt: false }],
  ] as const;

  test.describe('in the bar', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    for (const [name, key, keys] of cases) {
      test(`${name}+Enter clicks the highlighted row with ${name} held, for a new tab, and leaves the search as it was`, async ({ page }) => {
        await stubSearch(page, rows(3));
        await page.goto('/privacy');
        await openDesktop(page);
        await box(page).fill('e2e');
        await expect(row(page, 1)).toHaveClass(HIGHLIGHT);
        await page.keyboard.press('ArrowDown');
        await expect(row(page, 2)).toHaveClass(HIGHLIGHT);
        const clicks = await watchClicks(page);
        await page.keyboard.press(key);
        await expect.poll(clicks).toEqual([{ href: '/levels/xion#e2e-row-2', target: '_blank', prevented: false, ...keys }]);
        expect(page.url(), 'this tab stays').toMatch(/\/privacy$/);
        await expect(box(page)).toHaveValue('e2e');
        await expect(box(page)).toBeFocused();
        await expect(row(page, 2)).toHaveClass(HIGHLIGHT);
        await expect(row(page, 2)).not.toHaveAttribute('target');
      });
    }
  });

  test.describe('in the phone menu, at a tablet width', () => {
    test.use({ viewport: { width: 820, height: 1180 } });

    test('Cmd+Enter clicks the first row with Cmd held, for a new tab, and leaves the menu as it was', async ({ page }) => {
      await stubSearch(page, rows(3));
      await page.goto('/privacy');
      await openPhone(page);
      await phoneBox(page).fill('e2e');
      await expect(phoneRow(page, 1)).toHaveClass(HIGHLIGHT);
      const clicks = await watchClicks(page);
      await page.keyboard.press('Meta+Enter');
      await expect.poll(clicks).toEqual([{ href: '/levels/xion#e2e-row-1', target: '_blank', prevented: false, ctrl: false, shift: false, meta: true, alt: false }]);
      expect(page.url(), 'this tab stays').toMatch(/\/privacy$/);
      await expect(phoneBox(page)).toHaveValue('e2e');
      await expect(phoneBox(page)).toBeFocused();
      await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true');
    });
  });
});

// A screen reader's activation gives focus back with the ring, as a key does: Chromium's clicks
// with the left button still held (buttons 1) and Firefox's with no pointer type, where a real
// click has released the button and has one. Replayed as each engine's source dispatches them, on
// Close search and on the result for the page already open. A real click still gives none
// (search-focus.spec.ts and menu-drawer.spec.ts).
test.describe("a screen reader's activation", () => {
  const SEQUENCES = {
    // Focus first, then pointerdown, mousedown, pointerup, mouseup and a click with detail 1,
    // pointer type "mouse" and buttons 1 (ax_object.cc, simulated_event_util.cc).
    Chromium: (el: HTMLElement) => {
      el.focus();
      const o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 1, clientY: 1 };
      el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerType: 'mouse', pointerId: 1, isPrimary: true, buttons: 1 }));
      el.dispatchEvent(new MouseEvent('mousedown', { ...o, buttons: 1 }));
      el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerType: 'mouse', pointerId: 1, isPrimary: true, buttons: 1 }));
      el.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 1 }));
      el.dispatchEvent(new PointerEvent('click', { ...o, pointerType: 'mouse', pointerId: 1, isPrimary: true, detail: 1, buttons: 1 }));
    },
    // Mousedown, mouseup and a click with detail 1 and no pointer type, with no pointer events
    // (LocalAccessible.cpp).
    Firefox: (el: HTMLElement) => {
      const o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 1, clientY: 1 };
      el.dispatchEvent(new MouseEvent('mousedown', { ...o, buttons: 1 }));
      el.dispatchEvent(new MouseEvent('mouseup', o));
      el.dispatchEvent(new PointerEvent('click', { ...o, pointerType: '', pointerId: 0, detail: 1 }));
    },
  };
  const ringOn = (target: Locator) => target.evaluate(el => el === document.activeElement && el.matches(':focus-visible'));
  const LEVEL = '/levels/eidos-7';

  for (const [engine, activate] of Object.entries(SEQUENCES)) {
    test.describe(`as ${engine} sends it`, () => {
      test.describe('in the bar', () => {
        test.use({ viewport: { width: 1280, height: 800 } });

        test('on Close search gives the Search button focus with the ring', async ({ page }) => {
          await page.goto('/privacy');
          await page.mouse.move(5, 700);
          await openDesktop(page);
          await page.getByRole('button', { name: 'Close search', exact: true }).evaluate(activate);
          await expect(searchButton(page)).toBeFocused();
          expect(await ringOn(searchButton(page)), 'the ring shows').toBe(true);
        });

        test('on the result for the page already open gives the Search button focus with the ring', async ({ page }) => {
          await stubSearch(page, [{ kind: 'level', title: 'E2E page', url: LEVEL }]);
          await page.goto(LEVEL);
          await page.mouse.move(5, 700);
          await openDesktop(page);
          await box(page).fill('e2e');
          await panel(page).getByRole('option', { name: 'E2E page', exact: true }).evaluate(activate);
          await expect(searchButton(page)).toBeFocused();
          expect(await ringOn(searchButton(page)), 'the ring shows').toBe(true);
        });
      });

      test.describe('in the phone menu', () => {
        test.use({ viewport: { width: 390, height: 844 } });

        test('on the result for the page already open gives the menu button focus with the ring', async ({ page }) => {
          await stubSearch(page, [{ kind: 'level', title: 'E2E page', url: LEVEL }]);
          await page.goto(LEVEL);
          await openPhone(page);
          await phoneBox(page).fill('e2e');
          const result = drawer(page).getByRole('option', { name: 'E2E page', exact: true });
          await expect(result).toBeVisible();
          // A press on the status line first, so nothing wears the ring as the activation comes, as
          // after a screen reader's, which focuses as a mouse does.
          await drawer(page).getByText('1 result found', { exact: true }).click();
          await result.evaluate(activate);
          await expect(menuButton(page)).toBeFocused();
          expect(await ringOn(menuButton(page)), 'the ring shows').toBe(true);
        });
      });
    });
  }
});
