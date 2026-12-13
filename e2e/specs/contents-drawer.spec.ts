import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { focusLastIn, inertInRoot, tabStops, underInert } from '../helpers/inert';
import { pressAsSafari, tapAsSafari } from '../helpers/safari';
import { tabStartsHere } from '../helpers/scroll';

// The phone Contents drawer (FloatingTOC) slides out of view when it closes. Inert keeps
// its links out of the tab order then, its close button has a name, and closing it from
// the keyboard gives focus back to the Contents button instead of dropping it. Like the
// lightbox, it closes at once on any navigation (Back and Forward keep the page mounted when
// the other entry's data is cached), unless it was opened for the page still rendering. While it
// is open everything else is inert, as behind a modal dialog: its backdrop covers the navbar too.
// Opening it shows the entry for the section on screen, scrolled into the list's view, and opened by
// a key puts focus on it, with the ring. A key's way out gives focus back to the Contents button,
// from the drawer or from nothing, with the ring as the browser shows it. A tap or a click moves no
// focus, opening or closing (on iOS a tap focuses nothing, and focus left on the fixed Contents button
// made a pinch zoom likelier to kill the tab on a long page): a control in the drawer a click focused
// gives it up, and the next Tab starts where the reader is.

const LEVEL = '/levels/eidos-7';
const SECTION = 'parking-tower';
// Its cards link each other, which makes two entries of one page.
const TYPE = '/cosmetics/nano-suits';

const contents = (page: Page) => page.getByRole('button', { name: 'Open table of contents', exact: true });
const closeButton = (page: Page) => page.getByRole('button', { name: 'Close table of contents', exact: true });
// The drawer's copy of an entry: the sidebar's copy is display:none below lg.
const drawerEntry = (page: Page) => page.locator(`a[href="#${SECTION}"]:not(aside a)`);
// The drawer itself: the panel whose header holds the close button.
const DRAWER = 'nav:has(> div > button[aria-label="Close table of contents"])';
const drawer = (page: Page) => page.locator(DRAWER);
const backdrop = (page: Page) => page.locator('div.inset-0.z-50.bg-black\\/60');
// The level page's own Next link, to the level after it.
const nextLink = (page: Page) => page.locator('main a').filter({ hasText: /^Next/ });

// Where the focused element sits, against the viewport: the closed drawer is below it.
const focusedBox = (page: Page) => page.evaluate(() => {
  const r = document.activeElement!.getBoundingClientRect();
  return { top: Math.round(r.top), viewport: window.innerHeight };
});

const openByKeyboard = async (page: Page) => {
  await contents(page).focus();
  await page.keyboard.press('Enter');
  await expect(drawer(page)).not.toHaveAttribute('inert');
};

// Opens the drawer with a press, by default a click, which moves no focus, and waits out the slide.
const openByClick = async (page: Page, press: (x: Locator) => Promise<void> = x => x.click()) => {
  await press(contents(page));
  await expect(drawer(page)).not.toHaveAttribute('inert');
  await drawer(page).evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
};

// Focus is on nothing: the page itself.
const focusOnNothing = (page: Page) => page.evaluate(() => !document.activeElement || document.activeElement === document.body);
// Whether focus is anywhere in the drawer.
const focusInDrawer = (page: Page) => page.evaluate(selector => document.querySelector(selector)!.contains(document.activeElement), DRAWER);

// Xion scrolled near its end, where a section far down the drawer's list is lit.
const xionNearItsEnd = async (page: Page) => {
  await page.goto('/levels/xion');
  await expect(page.locator('section[id] article[id]').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight - 2 * innerHeight));
  await expect(drawer(page).locator('[aria-current="location"]')).toHaveCount(1);
};

// The focused entry, or with lit the lit one: whether it is lit, where it sits against the list's
// inside (a whole entry has top >= 0 and bottom <= 0), how far the list has scrolled, whether it shows
// the ring, and the page's offset.
const focusedEntry = (page: Page, lit = false) => page.evaluate(({ lit, selector }) => {
  const entry = lit ? document.querySelector<HTMLElement>(`${selector} a[aria-current="location"]`)! : document.activeElement as HTMLElement;
  const list = entry.closest<HTMLElement>('.overflow-y-auto')!;
  const top = list.getBoundingClientRect().top + list.clientTop;
  const r = entry.getBoundingClientRect();
  return {
    lit: entry.getAttribute('aria-current'),
    top: r.top - top,
    bottom: r.bottom - (top + list.clientHeight),
    scrolled: list.scrollTop,
    ring: entry.matches(':focus-visible'),
    y: scrollY,
  };
}, { lit, selector: DRAWER });

// A level page has rendered in full: its heading, then its cards. The address changes before
// the page does, so a wait on the address alone would find the last page.
const showsLevel = async (page: Page, name: string) => {
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  await expect(page.locator('section[id] article[id]').first()).toBeVisible();
};

// Eidos 7's Next link, to Xion: a second page of the same route.
const toXion = async (page: Page) => {
  await nextLink(page).click();
  await showsLevel(page, 'Xion');
};

// Back (-1) or Forward (1) with the drawer open, read in the first frame after it, where a
// drawer still sliding away would be on screen with its transition running. `kept` says the
// page stayed mounted.
const travel = (page: Page, delta: -1 | 1) => page.evaluate(({ delta, selector }) =>
  new Promise<{ wasOpen: boolean; kept: boolean; inert: boolean; onScreen: boolean; transitions: number }>(resolve => {
    const before = document.querySelector(selector)!;
    const wasOpen = !before.hasAttribute('inert');
    addEventListener('popstate', () => requestAnimationFrame(() => {
      const panel = document.querySelector(selector)!;
      resolve({
        wasOpen,
        kept: panel === before,
        inert: panel.hasAttribute('inert'),
        onScreen: panel.getBoundingClientRect().top < innerHeight,
        transitions: panel.getAnimations().length,
      });
    }), { once: true });
    history.go(delta);
  }), { delta, selector: DRAWER });
const PUT_AWAY = { wasOpen: true, kept: true, inert: true, onScreen: false, transitions: 0 };

// Counts focus events on the Contents button from here on.
const countFocus = async (page: Page) => {
  await contents(page).evaluate(button => {
    const w = window as unknown as { contentsFocus?: number };
    if (w.contentsFocus === undefined) button.addEventListener('focus', () => { w.contentsFocus! += 1; });
    w.contentsFocus = 0;
  });
  return () => page.evaluate(() => (window as unknown as { contentsFocus: number }).contentsFocus);
};

// Counts the transitions the drawer itself starts from here on: one per slide.
const countSlides = async (page: Page) => {
  await drawer(page).evaluate(panel => {
    const w = window as unknown as { drawerSlides: number };
    w.drawerSlides = 0;
    panel.addEventListener('transitionrun', e => { if (e.target === panel) w.drawerSlides += 1; });
  });
  return () => page.evaluate(() => (window as unknown as { drawerSlides: number }).drawerSlides);
};

// React Router's key for the entry the browser is on, as the drawer reads it.
const entryKey = (page: Page) => page.evaluate(() => {
  const key = (history.state as { key?: unknown } | null)?.key;
  return typeof key === 'string' ? key : 'default';
});

// Follows the level page's Next link to `path` and presses Contents while React renders that
// page, before it commits: StructuredData turns the new page's crumbs into JSON as it renders
// (as in filter-pills.spec.ts), and a press queued then lands when React next yields. Records
// the heading the drawer opened under, and whether the press was made. With `thenBack`, Back
// follows the press before the page can commit, and `headings` records each heading shown, from
// the one on screen now.
const pressWhileRendering = (page: Page, path: string, thenBack = false) => page.evaluate(({ path, thenBack, selector }) => {
  const w = window as unknown as { pressed: boolean; openedUnder: string | null; headings: string[] };
  w.pressed = false;
  w.openedUnder = null;
  w.headings = [document.querySelector('main h1')?.textContent ?? ''];
  const panel = document.querySelector(selector)!;
  new MutationObserver((_, observer) => {
    if (panel.hasAttribute('inert')) return;
    w.openedUnder = document.querySelector('main h1')?.textContent ?? '';
    observer.disconnect();
  }).observe(panel, { attributes: true, attributeFilter: ['inert'] });
  if (thenBack) {
    new MutationObserver(() => {
      const heading = document.querySelector('main h1')?.textContent ?? '';
      if (w.headings.at(-1) !== heading) w.headings.push(heading);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  }
  const press = document.querySelector<HTMLElement>('button[aria-label="Open table of contents"]')!;
  const stringify = JSON.stringify;
  JSON.stringify = function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
    const [value] = args;
    if (Array.isArray(value) && value.some(crumb => (crumb as { path?: string } | null)?.path === path)) {
      JSON.stringify = stringify;
      queueMicrotask(() => {
        w.pressed = true;
        press.click();
        if (thenBack) setTimeout(() => history.back(), 0);
      });
    }
    return stringify.apply(this, args);
  } as typeof JSON.stringify;
  Array.from(document.querySelectorAll<HTMLAnchorElement>(`main a[href="${path}"]`))
    .find(a => /^Next/.test(a.textContent ?? ''))!.click();
}, { path, thenBack, selector: DRAWER });

// Back while React renders `path`, the page a link is taking the browser to: StructuredData turns
// that page's crumbs into JSON as it renders, after the drawer has rendered. Records the drawer in
// the first frame after Back, and each heading shown, from the one on screen now.
interface AfterBack { inert: boolean; onScreen: boolean; transitions: number }
const backWhileRendering = (page: Page, path: string) => page.evaluate(({ path, selector }) => {
  const w = window as unknown as { afterBack: AfterBack | null; headings: string[] };
  w.afterBack = null;
  w.headings = [document.querySelector('main h1')?.textContent ?? ''];
  addEventListener('popstate', () => requestAnimationFrame(() => {
    const panel = document.querySelector(selector)!;
    w.afterBack = {
      inert: panel.hasAttribute('inert'),
      onScreen: panel.getBoundingClientRect().top < innerHeight,
      transitions: panel.getAnimations().length,
    };
  }), { once: true });
  new MutationObserver(() => {
    const heading = document.querySelector('main h1')?.textContent ?? '';
    if (w.headings.at(-1) !== heading) w.headings.push(heading);
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
  const stringify = JSON.stringify;
  JSON.stringify = function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
    const [value] = args;
    if (Array.isArray(value) && value.some(crumb => (crumb as { path?: string } | null)?.path === path)) {
      JSON.stringify = stringify;
      setTimeout(() => history.back(), 0);
    }
    return stringify.apply(this, args);
  } as typeof JSON.stringify;
}, { path, selector: DRAWER });

// A same-page wikilink on a card, to a card the default view shows.
async function samePageLink(page: Page): Promise<string> {
  await page.locator('section[id] article[id]').first().waitFor();
  const href = await page.evaluate((path) => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>(`article a[href^="${path}#"]`)) {
      const href = a.getAttribute('href')!;
      if (document.getElementById(decodeURIComponent(href.slice(href.indexOf('#') + 1)))?.matches('article[id]')) return href;
    }
    return null;
  }, TYPE);
  expect(href, `a card on ${TYPE} links another card on it`).not.toBeNull();
  return href!;
}

test.describe('the phone Contents drawer', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ context, page }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.goto(LEVEL);
    await expect(page.locator('section[id] article[id]').first()).toBeVisible();
  });

  test('keeps its links out of the tab order while closed', async ({ page }) => {
    await drawerEntry(page).focus();
    await expect(drawerEntry(page)).not.toBeFocused();

    // The drawer follows the Contents button in the page, so Tab would enter it.
    await contents(page).focus();
    await page.keyboard.press('Tab');
    const { top, viewport } = await focusedBox(page);
    expect(top, 'the next stop is on screen, not in the hidden drawer').toBeLessThan(viewport);
  });

  test('the desktop layout puts it away from 1024 wide, not before, and it stays closed back at a phone width', async ({ page }) => {
    await openByClick(page);
    // One pixel short of lg: the drawer still shows, so it stays open.
    await page.setViewportSize({ width: 1023, height: 844 });
    await expect(drawer(page), 'the drawer still shows').toBeVisible();
    await expect(drawer(page), 'still open').not.toHaveAttribute('inert');
    // A tablet turned to landscape, or a window widened: the drawer and its backdrop hide from lg.
    await page.setViewportSize({ width: 1024, height: 844 });
    await expect(drawer(page), 'put away').toHaveAttribute('inert');
    await expect(backdrop(page), 'its backdrop gone').toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(drawer(page), 'still closed').toHaveAttribute('inert');
    await expect(backdrop(page)).toHaveCount(0);
    const { top, viewport } = await page.evaluate((selector) => ({
      top: Math.round(document.querySelector(selector)!.getBoundingClientRect().top), viewport: window.innerHeight,
    }), DRAWER);
    expect(top, 'below the window').toBeGreaterThanOrEqual(viewport);
  });

  test('names its close button and hands focus back on each way out', async ({ page }) => {
    // At the top nothing is lit, so focus goes to the first entry, just after the close button.
    await openByKeyboard(page);
    await expect(drawer(page).locator('a[href]').first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(closeButton(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(contents(page)).toBeFocused();

    await openByKeyboard(page);
    await drawerEntry(page).focus();
    await page.keyboard.press('Escape');
    await expect(contents(page)).toBeFocused();

    // Choosing an entry jumps to it, and focus still comes back to the button.
    await openByKeyboard(page);
    await drawerEntry(page).focus();
    await page.keyboard.press('Enter');
    await expect(contents(page)).toBeFocused();
    await expect.poll(() => page.evaluate((id) =>
      Math.round(document.getElementById(id)!.getBoundingClientRect().top), SECTION)).toBe(81);
  });

  // Xion's 13 places fill more than the drawer's list shows on a phone this short.
  test.describe('opened on a short phone', () => {
    test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });

    test('from the keyboard, it puts focus on the entry for the section on screen, scrolled into view, with the ring', async ({ page }) => {
      await xionNearItsEnd(page);
      const y = await page.evaluate(() => scrollY);
      await openByKeyboard(page);
      const entry = await focusedEntry(page);
      expect(entry, 'the lit entry, with the ring, the page unmoved').toMatchObject({ lit: 'location', ring: true, y });
      expect(entry.scrolled, 'the list scrolled to it').toBeGreaterThan(0);
      expect(entry.top, 'whole in view').toBeGreaterThanOrEqual(0);
      expect(Math.abs(entry.bottom), 'the list scrolled the least it could').toBeLessThanOrEqual(1);
    });

    for (const [how, press] of [
      ['a click', (x: Locator) => x.click()],
      ['a tap', (x: Locator) => x.tap()],
      ["Safari's tap", tapAsSafari],
    ] as const) {
      test(`by ${how}, it shows that entry, scrolled into view, and moves no focus`, async ({ page }) => {
        await xionNearItsEnd(page);
        const y = await page.evaluate(() => scrollY);
        await press(contents(page));
        await expect(drawer(page)).not.toHaveAttribute('inert');
        const entry = await focusedEntry(page, true);
        expect(entry, 'the lit entry, the page unmoved').toMatchObject({ lit: 'location', y });
        expect(entry.scrolled, 'the list scrolled to it').toBeGreaterThan(0);
        expect(entry.top, 'whole in view').toBeGreaterThanOrEqual(0);
        expect(Math.abs(entry.bottom), 'the list scrolled the least it could').toBeLessThanOrEqual(1);
        expect(await focusInDrawer(page), 'no focus in the drawer').toBe(false);
        if (press === tapAsSafari) expect(await focusOnNothing(page), 'focus on nothing, as on iOS').toBe(true);
      });
    }
  });

  test('a press on the backdrop moves no focus, even after a keyboard open', async ({ page }) => {
    await openByKeyboard(page);
    await expect(drawer(page).locator('a[href]').first(), 'the keyboard put focus in it').toBeFocused();
    const focuses = await countFocus(page);
    // It dims with no blur: on iOS a full-screen backdrop-filter holds a 3x copy of the page.
    await expect(backdrop(page)).toHaveCSS('backdrop-filter', 'none');
    // Above the drawer, where the press lands on the backdrop and moves focus to nothing.
    await backdrop(page).click({ position: { x: 195, y: 100 } });
    await expect(drawer(page)).toHaveAttribute('inert');
    expect(await focusOnNothing(page), 'focus on nothing').toBe(true);
    expect(await focuses(), 'the Contents button took no focus').toBe(0);
  });

  test.describe("Safari's press, which focuses nothing", () => {
    test.use({ hasTouch: true });

    for (const [how, press] of [['click', pressAsSafari], ['tap', tapAsSafari]] as const) {
      test(`a ${how} on the close button moves no focus`, async ({ page }) => {
        await openByClick(page, press);
        const focuses = await countFocus(page);
        await press(closeButton(page));
        await expect(drawer(page)).toHaveAttribute('inert');
        expect(await focusOnNothing(page), 'focus on nothing').toBe(true);
        expect(await focuses(), 'the Contents button took no focus').toBe(0);
      });

      test(`a ${how} on an entry jumps to it and moves no focus`, async ({ page }) => {
        await openByClick(page, press);
        const focuses = await countFocus(page);
        await press(drawerEntry(page));
        await expect(drawer(page)).toHaveAttribute('inert');
        await expect.poll(() => page.evaluate((id) =>
          Math.round(document.getElementById(id)!.getBoundingClientRect().top), SECTION)).toBe(81);
        expect(await focusOnNothing(page), 'focus on nothing').toBe(true);
        expect(await focuses(), 'the Contents button took no focus').toBe(0);
      });
    }
  });

  test.describe("Chromium's press, which focuses the link pressed", () => {
    test.use({ hasTouch: true });

    for (const [how, press] of [
      ['click', (x: Locator) => x.click()],
      ['tap', (x: Locator) => x.tap()],
    ] as const) {
      test(`a real ${how} on an entry jumps to it, gives up the focus the ${how} gave it, and Tab starts there`, async ({ page }) => {
        await openByClick(page, press);
        const focuses = await countFocus(page);
        await press(drawerEntry(page));
        await expect(drawer(page)).toHaveAttribute('inert');
        await expect.poll(() => page.evaluate((id) =>
          Math.round(document.getElementById(id)!.getBoundingClientRect().top), SECTION)).toBe(81);
        expect(await focusOnNothing(page), 'focus on nothing').toBe(true);
        expect(await focuses(), 'the Contents button took no focus').toBe(0);
        await tabStartsHere(page);
      });
    }
  });

  test('a real click on the close button after a keyboard open gives up the focus in the drawer', async ({ page }) => {
    await openByKeyboard(page);
    const focuses = await countFocus(page);
    await closeButton(page).click();
    await expect(drawer(page)).toHaveAttribute('inert');
    expect(await focusOnNothing(page), 'focus on nothing').toBe(true);
    expect(await focuses(), 'the Contents button took no focus').toBe(0);
  });

  test('Back and Forward between two levels put it away at once', async ({ page }) => {
    await toXion(page);
    await openByClick(page);
    expect(await travel(page, -1)).toEqual(PUT_AWAY);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));

    await openByClick(page);
    expect(await travel(page, 1)).toEqual(PUT_AWAY);
    await expect(page).toHaveURL(/\/levels\/xion$/);
  });

  test('Back while it slides shut ends the slide', async ({ page }) => {
    // In Chromium, listeners on window run in the order they were added, capture or not, so one
    // added before the app's own reads the slide as Back lands, before React Router hands React
    // the other page.
    await page.addInitScript(() => {
      addEventListener('popstate', () => (window as unknown as { onBack?: () => void }).onBack?.());
    });
    await page.goto(LEVEL);
    await expect(page.locator('section[id] article[id]').first()).toBeVisible();
    await toXion(page);
    await openByClick(page);
    const shut = await page.evaluate((selector) =>
      new Promise<{ sliding: boolean; onScreen: boolean; transitions: number }>(resolve => {
        const w = window as unknown as { onBack?: () => void };
        const panel = document.querySelector(selector)!;
        w.onBack = () => {
          w.onBack = undefined;
          const sliding = panel.getAnimations().length > 0;
          requestAnimationFrame(() => resolve({
            sliding,
            onScreen: panel.getBoundingClientRect().top < innerHeight,
            transitions: panel.getAnimations().length,
          }));
        };
        document.querySelector<HTMLElement>('button[aria-label="Close table of contents"]')!.click();
        requestAnimationFrame(() => history.back());
      }), DRAWER);
    expect(shut).toEqual({ sliding: true, onScreen: false, transitions: 0 });
  });

  test('Back between two entries of one page puts it away at once', async ({ page }) => {
    await page.goto(TYPE);
    const href = await samePageLink(page);
    await page.locator(`article a[href="${href}"]`).first().evaluate(a => (a as HTMLElement).click());
    // The new entry has rendered once its jump hands focus to the card's heading.
    const id = decodeURIComponent(href.slice(href.indexOf('#') + 1));
    await expect(page.locator(`[id="${id}"]`).getByRole('heading')).toBeFocused();

    await openByClick(page);
    expect(await travel(page, -1)).toEqual(PUT_AWAY);
    expect(await page.evaluate(() => location.hash)).toBe('');
  });

  test('Back with focus in it hands focus to the Contents button', async ({ page }) => {
    await toXion(page);
    await openByKeyboard(page);
    const link = drawer(page).locator('a[href="#main-gate"]');
    await link.focus();
    const focused = (await link.elementHandle())!;
    const focuses = await countFocus(page);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(drawer(page)).toHaveAttribute('inert');
    expect(await focused.evaluate(a => a.isConnected), 'the focused link stayed in the page').toBe(true);
    await expect(contents(page)).toBeFocused();
    expect(await focuses(), 'one move, from the drawer').toBe(1);
  });

  test('Back hands focus to the Contents button though the focused link goes with the page', async ({ page }) => {
    await toXion(page);
    await openByKeyboard(page);
    const link = drawer(page).locator('a[href="#burning-xion"]');
    await link.focus();
    const focused = (await link.elementHandle())!;
    const focuses = await countFocus(page);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(drawer(page)).toHaveAttribute('inert');
    expect(await focused.evaluate(a => a.isConnected), 'Back took the focused link out of the page').toBe(false);
    await expect(contents(page)).toBeFocused();
    expect(await focuses(), 'one move, from the drawer').toBe(1);
  });

  test('Escape or Back with focus outside it, on a toast, leaves focus where it is', async ({ page }) => {
    // A guest's checkmark the browser won't keep raises a toast, which renders outside the app: the
    // one place outside the open drawer that takes focus.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); },
      });
    });
    await page.goto(LEVEL);
    await showsLevel(page, 'Eidos 7');
    await toXion(page);
    await page.locator('section[id] article[id]').first().getByRole('button', { name: 'Mark as found', exact: true }).click();
    const dismiss = page.getByRole('status').getByRole('button', { name: 'Dismiss', exact: true });
    await expect(dismiss).toBeVisible();
    // A pointer over the toast keeps it up. It covers the Contents button, so the keyboard opens it.
    await dismiss.hover();
    await openByKeyboard(page);
    await focusLastIn(page, DRAWER);
    await page.keyboard.press('Tab');
    await expect(dismiss, 'the toast stays reachable').toBeFocused();
    const focuses = await countFocus(page);
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveAttribute('inert');
    await expect(dismiss, 'Escape').toBeFocused();
    expect(await focuses(), 'the Contents button took no focus from Escape').toBe(0);

    await openByKeyboard(page);
    await focusLastIn(page, DRAWER);
    await page.keyboard.press('Tab');
    await expect(dismiss).toBeFocused();
    const backFocuses = await countFocus(page);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect(drawer(page)).toHaveAttribute('inert');
    await expect(dismiss, 'Back').toBeFocused();
    expect(await backFocuses(), 'the Contents button took no focus from Back').toBe(0);
  });

  test('Tab past its end never reaches the page or the bar behind it, which take no focus', async ({ page }) => {
    await openByClick(page);
    // Its last entry: a level's last place, or the e2e fixture's.
    await focusLastIn(page, DRAWER);
    const stops = await tabStops(page, 6, { drawer: DRAWER });
    expect(stops.filter(stop => stop !== 'drawer' && stop !== 'nothing'), 'nothing behind the drawer').toEqual([]);
    expect(stops, 'Tab comes back round into the drawer').toContain('drawer');
    for (const behind of [nextLink(page), page.locator('nav a[href="/"]').first(), contents(page)]) {
      await behind.focus();
      await expect(behind, 'refuses focus').not.toBeFocused();
    }
  });

  test('an element added beside it while it is open is inert until it closes, unless its owner made it inert meanwhile', async ({ page }) => {
    await openByClick(page);
    // As a section that loads late would be, in the drawer's own parent. The second one's owner
    // lifts its inert while the drawer is open, which holds, and then sets it, which outlasts the drawer.
    const added = await page.evaluate(async (selector) => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const [plain, owned] = ['e2e-late', 'e2e-owned'].map((id) => {
        const late = document.createElement('button');
        late.id = id;
        document.querySelector(selector)!.parentElement!.append(late);
        return late;
      });
      await frame();
      const taken = plain.inert && owned.inert;
      owned.inert = false;
      await frame();
      const held = owned.inert;
      owned.inert = true;
      await frame();
      return { taken, held };
    }, DRAWER);
    expect(added, 'inert while the drawer is open, the owner\'s lift included').toEqual({ taken: true, held: true });
    await closeButton(page).click();
    await expect(drawer(page)).toHaveAttribute('inert');
    await expect(page.locator('#e2e-late')).not.toHaveAttribute('inert');
    await expect(page.locator('#e2e-owned'), 'as its owner left it').toHaveAttribute('inert');
  });

  test('closing it gives every element back the inert state it had, the closed phone menu included', async ({ page }) => {
    const before = await inertInRoot(page);
    await openByClick(page);
    expect(await underInert(page.getByRole('heading', { level: 1 })), 'everything else is inert while it is open').toBe(true);
    await closeButton(page).click();
    await expect(drawer(page)).toHaveAttribute('inert');
    expect(await inertInRoot(page)).toEqual(before);
    // Inert through its own prop: lifted, it would put the menu's links in the Tab order off screen.
    await expect(page.locator('#mobile-menu')).toHaveAttribute('inert', '');
  });

  test('a route change or leaving the page while it is open gives every element back the inert state it had', async ({ page }) => {
    // Read where the Next link's click leaves Eidos 7, and where Back returns: the desktop Back to
    // top is inert only near the top.
    await nextLink(page).scrollIntoViewIfNeeded();
    const backToTop = page.locator('button.lg\\:flex[aria-label="Back to top"]');
    await expect(backToTop).not.toHaveAttribute('inert');
    const eidos = await inertInRoot(page);
    await toXion(page);
    await openByClick(page);
    await page.goBack();
    await showsLevel(page, 'Eidos 7');
    await expect(drawer(page)).toHaveAttribute('inert');
    await expect(backToTop).not.toHaveAttribute('inert');
    expect(await inertInRoot(page), 'Back').toEqual(eidos);

    // A link followed by a script, which inert doesn't stop, to a page with no Contents drawer.
    await openByClick(page);
    await page.locator('nav a[href="/"]').first().evaluate(a => (a as HTMLAnchorElement).click());
    await expect(page).toHaveURL(/\/$/);
    await expect(contents(page)).toHaveCount(0);
    await expect(page.locator('#mobile-menu')).toHaveAttribute('inert', '');
    const home = await inertInRoot(page);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(home, 'as on a fresh load of the home page').toEqual(await inertInRoot(page));
  });

  test('slides again once a navigation has put it away', async ({ page }) => {
    await toXion(page);
    await openByClick(page);
    expect(await travel(page, -1)).toEqual(PUT_AWAY);

    const slides = await countSlides(page);
    await contents(page).click();
    await expect.poll(slides, 'the open slides').toBe(1);
    await closeButton(page).click();
    await expect.poll(slides, 'the close slides').toBe(2);
    await expect(drawer(page)).toHaveAttribute('inert');
  });

  test('a typed fragment puts it away', async ({ page }) => {
    // The visit's first entry and a typed fragment's both have the key 'default'.
    expect(await entryKey(page), "the visit's first entry").toBe('default');
    await openByClick(page);
    await page.evaluate((id) => { location.hash = `#${id}`; }, SECTION);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}#${SECTION}$`));
    expect(await entryKey(page), "the fragment's entry").toBe('default');
    await expect(drawer(page)).toHaveAttribute('inert');
  });

  test("a Contents press while a link's page still renders keeps it open on that page", async ({ page }) => {
    // Xion first, so its data is cached and the move back renders it in full, across React's yields.
    await toXion(page);
    await page.goBack();
    await showsLevel(page, 'Eidos 7');

    await pressWhileRendering(page, '/levels/xion');
    await showsLevel(page, 'Xion');
    const race = await page.evaluate(() => {
      const w = window as unknown as { pressed: boolean; openedUnder: string | null };
      return { pressed: w.pressed, openedUnder: w.openedUnder };
    });
    expect(race, 'the press landed, and the drawer opened, while Eidos 7 was still on screen')
      .toEqual({ pressed: true, openedUnder: 'Eidos 7' });
    await expect(drawer(page)).not.toHaveAttribute('inert');
    await expect(drawer(page).locator('a[href="#burning-xion"]'), "it lists Xion's places").toHaveCount(1);
  });

  test("a Back that cancels a link's page still rendering puts it away", async ({ page }) => {
    // Eidos 7 reached by Back, so the Back that cancels Xion hands React Router the location it
    // already had: only the drawer's popstate listener sees it.
    await toXion(page);
    await page.goBack();
    await showsLevel(page, 'Eidos 7');

    await pressWhileRendering(page, '/levels/xion', true);
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect.poll(() => page.evaluate(() => (window as unknown as { openedUnder: string | null }).openedUnder),
      'the drawer opened while Eidos 7 was on screen').toBe('Eidos 7');
    await expect(drawer(page)).toHaveAttribute('inert');
    await showsLevel(page, 'Eidos 7');
    const race = await page.evaluate(() => {
      const w = window as unknown as { pressed: boolean; headings: string[] };
      return { pressed: w.pressed, headings: w.headings };
    });
    expect(race, 'the press landed, and Xion never showed').toEqual({ pressed: true, headings: ['Eidos 7'] });
  });

  test('a Back that cancels a link followed behind it puts it away', async ({ page }) => {
    // The check in Xion's render closes the drawer, though that render never commits, and the Back
    // hands React Router the location it already had: the popstate listener's close must apply.
    await toXion(page);
    await page.goBack();
    await showsLevel(page, 'Eidos 7');
    await openByClick(page);
    // A render of the drawer since it opened, as when another section lights up: until one, what
    // React kept of the open made it take the listener's close as a change.
    const lit = drawer(page).locator('[aria-current="location"]');
    await expect(lit, 'a section lit at the foot of Eidos 7').toHaveCount(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(lit, 'none lit at the top').toHaveCount(0);
    await backWhileRendering(page, '/levels/xion');
    // A script's click, which inert doesn't stop: the page behind the drawer takes no press.
    await nextLink(page).evaluate(a => (a as HTMLAnchorElement).click());
    const afterBack = () => page.evaluate(() => (window as unknown as { afterBack: AfterBack | null }).afterBack);
    await expect.poll(afterBack, 'Back landed').not.toBeNull();
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    expect(await afterBack(), 'put away at once').toEqual({ inert: true, onScreen: false, transitions: 0 });
    await showsLevel(page, 'Eidos 7');
    expect(await page.evaluate(() => (window as unknown as { headings: string[] }).headings), 'Xion never showed')
      .toEqual(['Eidos 7']);
  });
});
