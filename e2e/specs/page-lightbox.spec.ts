import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { pressAsSafari } from '../helpers/safari';
import { landsAt, leaveAt, savedY, settle, tabStartsHere } from '../helpers/scroll';
import { ACTIVATIONS, ringOn } from '../helpers/activation';

// The image viewer (PageLightbox, run by usePageLightbox) closes at once, without its fade, on
// any navigation, which can bring other slides: Back and Forward keep the page mounted when the
// other entry's data is cached.

const LEVEL = '/levels/eidos-7';
// The viewer: yarl's portal, the dialog it adds to the body while open.
const VIEWER = '.yarl__portal';
const viewer = (page: Page) => page.locator(VIEWER);
// The level page's own Next link, to the level after it.
const nextLink = (page: Page) => page.locator('main a').filter({ hasText: /^Next/ });

// A level page has rendered in full: its heading, then its cards. The address changes before
// the page does, so a wait on the address alone would find the last page. An open viewer hides
// the page from the accessibility tree, so this finds the heading only once it has closed.
const showsLevel = async (page: Page, name: string) => {
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  await expect(page.locator('section[id] article[id]').first()).toBeVisible();
};

// Eidos 7 reached by Back from Xion, so Xion's data is cached and the move there renders it in
// full, across React's yields.
const eidos7ByBack = async (page: Page) => {
  await nextLink(page).click();
  await showsLevel(page, 'Xion');
  await page.goBack();
  await showsLevel(page, 'Eidos 7');
};

interface Race {
  pressed: boolean;
  // With Back after a restart: whether React rendered the page again after the press.
  restarted: boolean;
  // Each heading shown, from the one on screen before the press.
  headings: string[];
  // Each heading the viewer was seen under.
  viewerUnder: string[];
  // With Back: whether the viewer was on screen in the first frame after it.
  openAfterBack: boolean | null;
}
const raceOf = (page: Page) => page.evaluate(() => (window as unknown as { race: Race }).race);

// Follows the level page's Next link to `path` and, while React renders that page, presses the
// last thumbnail on the page still on screen. StructuredData turns the new page's crumbs into
// JSON as it renders (as in filter-pills.spec.ts), and a press queued then lands when React next
// yields. With `back`, Back follows the press before the new page can commit: 'now', or 'after
// restart', once React renders that page again, since the press set aside the render under way.
type Back = 'none' | 'now' | 'after restart';
const pressWhileRendering = (page: Page, path: string, back: Back = 'none') => page.evaluate(({ path, back, selector }) => {
  const heading = () => document.querySelector('main h1')?.textContent ?? '';
  const race: Race = { pressed: false, restarted: false, headings: [heading()], viewerUnder: [], openAfterBack: null };
  (window as unknown as { race: Race }).race = race;
  new MutationObserver(() => {
    const shown = heading();
    if (race.headings.at(-1) !== shown) race.headings.push(shown);
    if (document.querySelector(selector) && !race.viewerUnder.includes(shown)) race.viewerUnder.push(shown);
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
  if (back !== 'none') {
    addEventListener('popstate', () => requestAnimationFrame(() => {
      race.openAfterBack = !!document.querySelector(selector);
    }), { once: true });
  }
  const thumbnails = document.querySelectorAll<HTMLElement>('section[id] article[id] button[type="button"]:has(img)');
  const thumbnail = thumbnails[thumbnails.length - 1];
  const stringify = JSON.stringify;
  let seen = false;
  JSON.stringify = function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
    const [value] = args;
    if (Array.isArray(value) && value.some(crumb => (crumb as { path?: string } | null)?.path === path)) {
      if (!seen) {
        seen = true;
        if (back !== 'after restart') JSON.stringify = stringify;
        queueMicrotask(() => {
          race.pressed = true;
          thumbnail.click();
          if (back === 'now') setTimeout(() => history.back(), 0);
        });
      } else if (race.pressed) {
        // The first time after the press: StrictMode's second render of the first pass comes before it.
        JSON.stringify = stringify;
        race.restarted = true;
        setTimeout(() => history.back(), 0);
      }
    }
    return stringify.apply(this, args);
  } as typeof JSON.stringify;
  Array.from(document.querySelectorAll<HTMLAnchorElement>(`main a[href="${path}"]`))
    .find(a => /^Next/.test(a.textContent ?? ''))!.click();
}, { path, back, selector: VIEWER });

test.describe('the image viewer', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ context, page }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.goto(LEVEL);
    await showsLevel(page, 'Eidos 7');
  });

  test("a thumbnail pressed while a link's page still renders closes as that page commits", async ({ page }) => {
    await eidos7ByBack(page);
    await pressWhileRendering(page, '/levels/xion');
    // By its markup: a viewer still open would hide the heading from getByRole.
    await expect(page.locator('main h1')).toHaveText('Xion');
    const race = await raceOf(page);
    expect({ pressed: race.pressed, openedUnder: race.viewerUnder[0] ?? null },
      'the press landed, and the viewer opened while Eidos 7 was on screen')
      .toEqual({ pressed: true, openedUnder: 'Eidos 7' });
    await expect(viewer(page)).toHaveCount(0);
    expect((await raceOf(page)).viewerUnder, 'it never showed over Xion').toEqual(['Eidos 7']);
    await showsLevel(page, 'Xion');
  });

  test("a Back that cancels a link's page still rendering closes it", async ({ page }) => {
    // The Back hands React Router the location it already had, as Eidos 7 was reached by Back
    // too: only the viewer's popstate listener sees it.
    await eidos7ByBack(page);
    await pressWhileRendering(page, '/levels/xion', 'now');
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect.poll(async () => (await raceOf(page)).openAfterBack !== null, 'Back landed').toBe(true);
    const race = await raceOf(page);
    expect({ pressed: race.pressed, headings: race.headings, viewerUnder: race.viewerUnder },
      'the press landed, the viewer opened over Eidos 7, and Xion never showed')
      .toEqual({ pressed: true, headings: ['Eidos 7'], viewerUnder: ['Eidos 7'] });
    await expect(viewer(page)).toHaveCount(0);
    expect(race.openAfterBack, 'gone in the first frame after Back, without the fade').toBe(false);
    await showsLevel(page, 'Eidos 7');
  });

  test("a Back once React has restarted that page's render still closes it", async ({ page }) => {
    // The check in the restarted render closes the viewer, though that render never commits: the
    // listener's close must still apply when Back lands after it.
    await eidos7ByBack(page);
    await pressWhileRendering(page, '/levels/xion', 'after restart');
    await expect(page).toHaveURL(new RegExp(`${LEVEL}$`));
    await expect.poll(async () => (await raceOf(page)).openAfterBack !== null, 'Back landed').toBe(true);
    const race = await raceOf(page);
    expect({ pressed: race.pressed, restarted: race.restarted, headings: race.headings, viewerUnder: race.viewerUnder },
      'the press landed, React rendered Xion again, the viewer opened over Eidos 7, and Xion never showed')
      .toEqual({ pressed: true, restarted: true, headings: ['Eidos 7'], viewerUnder: ['Eidos 7'] });
    await expect(viewer(page)).toHaveCount(0);
    expect(race.openAfterBack, 'gone in the first frame after Back').toBe(false);
    await showsLevel(page, 'Eidos 7');
  });
});

// The viewer gives focus back to the thumbnail that opened it. When Back or Forward closes it, the
// page then lands elsewhere: a thumbnail left off screen gives focus up, two frames on, so the
// reader's next Space scrolls the page rather than opening the viewer again.

// The nano suits type page, whose cards link other cards on it.
const TYPE = '/cosmetics/nano-suits';
const THUMBNAILS = 'section[id] article[id] button[type="button"]:has(img)';
const LOGO = 'nav a[href="/"]';
const thumbnailOf = (page: Page, id: string) => page.locator(`[id="${id}"] button[type="button"]:has(img)`).first();

interface CardLink { href: string; id: string; top: number; thumbnailBottom: number }

// Every link on the page to another card on it that has a thumbnail, with where that card and its
// first thumbnail sit on the page.
const cardLinks = (page: Page) => page.evaluate((path) => {
  const links: CardLink[] = [];
  for (const a of document.querySelectorAll<HTMLAnchorElement>(`article a[href^="${path}#"]`)) {
    const href = a.getAttribute('href')!;
    const id = decodeURIComponent(href.slice(href.indexOf('#') + 1));
    const card = document.getElementById(id);
    const thumbnail = card?.querySelector('button[type="button"]:has(img)');
    if (!card?.matches('article[id]') || !thumbnail) continue;
    const top = card.getBoundingClientRect().top + window.scrollY;
    links.push({ href, id, top, thumbnailBottom: thumbnail.getBoundingClientRect().bottom + window.scrollY });
  }
  return links;
}, TYPE);

// Follows a link on the page to another card on it, making a second entry of the page.
async function followCardLink(page: Page, link: CardLink) {
  await page.locator(`article a[href="${link.href}"]`).first().evaluate(a => (a as HTMLElement).click());
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash.slice(1)))).toBe(link.id);
  await expect(thumbnailOf(page, link.id)).toBeInViewport();
}

// Follows the link to the card furthest down the page, well away from the first entry. Returns
// that card's id.
async function followFarCardLink(page: Page): Promise<string> {
  const links = await cardLinks(page);
  expect(links.length, `a card on ${TYPE} links another card with a thumbnail`).toBeGreaterThan(0);
  const far = links.reduce((a, b) => (b.top > a.top ? b : a));
  expect(far.top, 'that card is well down the page').toBeGreaterThan(2000);
  await followCardLink(page, far);
  return far.id;
}

const openFromKeyboard = async (page: Page, thumbnail: Locator) => {
  await thumbnail.focus();
  await page.keyboard.press('Enter');
  await expect(viewer(page)).toHaveCount(1);
};

const openAsSafari = async (page: Page, thumbnail: Locator) => {
  await pressAsSafari(thumbnail);
  await expect(viewer(page)).toHaveCount(1);
};

// Chromium's click focuses the button, as a keyboard press does.
const openByClick = async (page: Page, thumbnail: Locator) => {
  await thumbnail.click();
  await expect(viewer(page)).toHaveCount(1);
};

const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>(resolve => {
  const step = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
  step(n);
}), n);

const hasFocus = (target: Locator) => target.evaluate(el => el === document.activeElement);
const focusOnPage = (page: Page) => page.evaluate(() => document.activeElement === document.body);

async function spaceScrolls(page: Page) {
  const y = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => window.scrollY), 'Space scrolls the page').toBeGreaterThan(y);
  await expect(viewer(page), 'and opens nothing').toHaveCount(0);
}

test.describe('focus after Back or Forward closes the viewer', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context, page }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.goto(TYPE);
    await page.locator(THUMBNAILS).first().waitFor();
  });

  for (const [how, open] of [
    ['the keyboard', openFromKeyboard],
    ['a click', openByClick],
    ['a Safari press', openAsSafari],
  ] as const) {
    test(`Back after ${how} opened it leaves focus on the page, so Space scrolls`, async ({ page }) => {
      const id = await followFarCardLink(page);
      const thumbnail = thumbnailOf(page, id);
      await open(page, thumbnail);
      await page.goBack();
      await expect(viewer(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
      await expect(thumbnail, 'off screen where Back lands').not.toBeInViewport();
      await expect.poll(() => focusOnPage(page), 'focus on the page').toBe(true);
      await spaceScrolls(page);
    });
  }

  test('Forward leaves focus on the page when it puts the thumbnail off screen', async ({ page }) => {
    await followFarCardLink(page);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    const thumbnail = page.locator(THUMBNAILS).first();
    await thumbnail.scrollIntoViewIfNeeded();
    await openFromKeyboard(page, thumbnail);
    await page.goForward();
    await expect(viewer(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => location.hash)).not.toBe('');
    await expect(thumbnail, 'off screen where Forward lands').not.toBeInViewport();
    await expect.poll(() => focusOnPage(page), 'focus on the page').toBe(true);
    await spaceScrolls(page);
  });

  // The thumbnail gives up focus, and Chromium would start the next Tab after it, thousands of pixels
  // from where Back landed.
  for (const [how, open] of [
    ['the keyboard', openFromKeyboard],
    ['a click', openByClick],
  ] as const) {
    test(`after Back once ${how} opened it, the next Tab starts where Back landed`, async ({ page }) => {
      const id = await followFarCardLink(page);
      const thumbnail = thumbnailOf(page, id);
      await open(page, thumbnail);
      await page.goBack();
      await expect(viewer(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
      await expect(thumbnail, 'off screen where Back lands').not.toBeInViewport();
      await expect.poll(() => focusOnPage(page), 'focus on the page').toBe(true);
      await tabStartsHere(page);
    });
  }

  test('after Forward puts the thumbnail off screen, the next Tab starts where Forward landed', async ({ page }) => {
    await followFarCardLink(page);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    const thumbnail = page.locator(THUMBNAILS).first();
    await thumbnail.scrollIntoViewIfNeeded();
    await openFromKeyboard(page, thumbnail);
    await page.goForward();
    await expect(viewer(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => location.hash)).not.toBe('');
    await expect(thumbnail, 'off screen where Forward lands').not.toBeInViewport();
    await expect.poll(() => focusOnPage(page), 'focus on the page').toBe(true);
    await tabStartsHere(page);
  });

  test('a thumbnail Back leaves behind the navbar gives up focus too', async ({ page }) => {
    const max = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    const link = (await cardLinks(page)).find(l => l.top > 2000 && l.thumbnailBottom < max - 1000);
    expect(link, 'a card link whose thumbnail the first entry can leave behind the navbar').toBeDefined();
    // The first entry with that thumbnail wholly behind the 65 px navbar, its bottom 40 px down.
    await settle(page);
    await leaveAt(page, Math.round(link!.thumbnailBottom - 40));
    await followCardLink(page, link!);
    const thumbnail = thumbnailOf(page, link!.id);
    await openFromKeyboard(page, thumbnail);
    await page.goBack();
    await expect(viewer(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    const bottom = await thumbnail.evaluate(el => el.getBoundingClientRect().bottom);
    expect(bottom > 0 && bottom <= 65, `its bottom (${bottom}) is behind the navbar`).toBe(true);
    await expect.poll(() => focusOnPage(page), 'focus on the page').toBe(true);
    await spaceScrolls(page);
  });

  test('a thumbnail still on screen where Back lands keeps focus', async ({ page }) => {
    const id = await followFarCardLink(page);
    const landing = Math.round(await page.evaluate(() => window.scrollY));
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    // The first entry just above the card, so its thumbnail shows from both entries.
    await settle(page);
    await leaveAt(page, landing - 100);
    expect(await followFarCardLink(page)).toBe(id);
    const thumbnail = thumbnailOf(page, id);
    await openFromKeyboard(page, thumbnail);
    await page.goBack();
    await expect(viewer(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    await expect(thumbnail, 'on screen where Back lands').toBeInViewport();
    await frames(page, 4);
    expect(await hasFocus(thumbnail), 'the thumbnail keeps focus').toBe(true);
  });

  test('focus the reader moves as Back lands stays where they put it', async ({ page }) => {
    const id = await followFarCardLink(page);
    await openFromKeyboard(page, thumbnailOf(page, id));
    // The reader's next Tab lands in the first frame after Back.
    await page.evaluate((logo) => {
      addEventListener('popstate', () => requestAnimationFrame(() => document.querySelector<HTMLElement>(logo)?.focus()), { once: true });
    }, LOGO);
    await page.goBack();
    await expect(viewer(page)).toHaveCount(0);
    await frames(page, 4);
    expect(await hasFocus(page.locator(LOGO).first()), 'the logo keeps focus').toBe(true);
  });

  for (const [how, close] of [
    ['Escape', (page: Page) => page.keyboard.press('Escape')],
    ['the close button', (page: Page) => viewer(page).getByRole('button', { name: 'Close' }).click()],
  ] as const) {
    test(`${how} gives focus back to the thumbnail`, async ({ page }) => {
      const id = await followFarCardLink(page);
      const thumbnail = thumbnailOf(page, id);
      await openFromKeyboard(page, thumbnail);
      await close(page);
      await expect(viewer(page)).toHaveCount(0);
      await frames(page, 4);
      expect(await hasFocus(thumbnail), 'the thumbnail has focus').toBe(true);
    });
  }

  // Browsers count a screen reader's press as a mouse's, so the thumbnail used to take focus back
  // with no ring. The viewer is opened by a real click, after which the browser shows none itself.
  for (const [engine, activate] of Object.entries(ACTIVATIONS)) {
    test(`a screen reader's press on the close button, as ${engine} sends it, gives focus back to the thumbnail with the ring`, async ({ page }) => {
      const thumbnail = page.locator(THUMBNAILS).first();
      await thumbnail.scrollIntoViewIfNeeded();
      await openByClick(page, thumbnail);
      await viewer(page).getByRole('button', { name: 'Close' }).evaluate(activate);
      await expect(viewer(page)).toHaveCount(0);
      await frames(page, 4);
      expect(await ringOn(thumbnail), 'the thumbnail has focus with the ring').toBe(true);
    });
  }

  test('a real click on the close button gives focus back to the thumbnail with no ring', async ({ page }) => {
    const thumbnail = page.locator(THUMBNAILS).first();
    await thumbnail.scrollIntoViewIfNeeded();
    await openByClick(page, thumbnail);
    await viewer(page).getByRole('button', { name: 'Close' }).click();
    await expect(viewer(page)).toHaveCount(0);
    await frames(page, 4);
    expect(await hasFocus(thumbnail), 'the thumbnail has focus').toBe(true);
    expect(await ringOn(thumbnail), 'no ring').toBe(false);
  });
});

// The viewer's own close (Escape, the close button, the backdrop) gives focus back to the thumbnail,
// which scrolls it into view while the viewer's scroll lock is still on, where no scroll counts:
// where the page is then is the reader's place, from the moment the close starts. In the dev build
// StrictMode's second pass makes that move as the viewer opens instead, so each test puts the page
// back first, under the lock, where that counts for nothing either.
test.describe('the place the viewer leaves the page at', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ context, page }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
    await page.goto(TYPE);
    await page.locator(THUMBNAILS).first().waitFor();
    await settle(page);
  });

  // The third thumbnail with only its top 60 px showing at the window's bottom, that place saved,
  // clicked there; then the page put back there under the viewer's lock.
  async function openNearTheBottom(page: Page) {
    const thumbnail = page.locator(THUMBNAILS).nth(2);
    const y = await thumbnail.evaluate(el => Math.round(el.getBoundingClientRect().top + window.scrollY - window.innerHeight + 60));
    const key = await leaveAt(page, y);
    const box = (await thumbnail.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, 900 - 30);
    await expect(viewer(page)).toHaveCount(1);
    await page.evaluate(y => window.scrollTo(0, y), y);
    await frames(page, 2);
    expect(await page.evaluate(() => Math.round(window.scrollY)), 'back where it was').toBe(y);
    expect(await savedY(page, key), 'nothing counts under the lock').toBe(y);
    return { y, key };
  }

  const closeButton = 'button[aria-label="Close"]';

  for (const [how, close] of [
    ['Escape', (page: Page) => page.keyboard.press('Escape')],
    ['the close button', (page: Page) => viewer(page).locator(closeButton).click()],
  ] as const) {
    test(`${how} saves the place its focus return scrolls to`, async ({ page }) => {
      const { y, key } = await openNearTheBottom(page);
      await close(page);
      await expect(viewer(page)).toHaveCount(0);
      const moved = await page.evaluate(() => Math.round(window.scrollY));
      expect(moved, "the close's focus return scrolled the thumbnail into view").toBeGreaterThan(y);
      await expect.poll(() => savedY(page, key)).toBe(moved);
    });
  }

  test('a reload as the viewer fades out comes back to where its close left the page', async ({ page }) => {
    const { y, key } = await openNearTheBottom(page);
    const reloaded = page.waitForEvent('framenavigated');
    // The close button, then a reload a task later: well inside the 150 ms fade, before the lock goes.
    const moved = await page.evaluate((selector) => {
      document.querySelector<HTMLButtonElement>(`.yarl__portal ${selector}`)!.click();
      setTimeout(() => location.reload(), 0);
      return Math.round(window.scrollY);
    }, closeButton);
    expect(moved, "the close's focus return scrolled the thumbnail into view").toBeGreaterThan(y);
    await reloaded;
    await page.locator(THUMBNAILS).first().waitFor();
    // The app's restore, which would otherwise take the place saved before the viewer opened.
    await landsAt(page, moved);
    expect(await savedY(page, key)).toBe(moved);
  });

  test("a move made as the viewer fades out, as WebKit's later focus return makes one, is saved too", async ({ page }) => {
    const { key } = await openNearTheBottom(page);
    // A further 200 px, 50 ms into the fade.
    const { later, locked } = await page.evaluate((selector) => new Promise<{ later: number; locked: boolean }>(resolve => {
      document.querySelector<HTMLButtonElement>(`.yarl__portal ${selector}`)!.click();
      const moved = window.scrollY;
      setTimeout(() => {
        window.scrollTo(0, moved + 200);
        resolve({ later: Math.round(window.scrollY), locked: document.body.classList.contains('yarl__no_scroll') });
      }, 50);
    }), closeButton);
    expect(locked, "under the viewer's lock").toBe(true);
    await expect(viewer(page)).toHaveCount(0);
    await expect.poll(() => savedY(page, key)).toBe(later);
  });
});
