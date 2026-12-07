import { test, expect, type Locator, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { readFixtures, setUserRole } from '../helpers/db';
import { BULK_COPY } from '../../client/src/constants/bulkProgressCopy';
import { ADMIN_COPY } from '../../client/src/constants/adminCopy';

// One focus ring across the site (client/src/index.css): for the keyboard only, a 2px solid line
// in an opaque soft grey, a pixel out, with rounded corners on links and buttons that have no
// radius of their own. Anything that styles its own focus keeps it: text fields their cyan border,
// menu items their highlight. Inside a scroll box that would clip it the ring is drawn inside, and
// the headings a link lands on draw none. Chromium matches :focus-visible on a scripted focus only
// after a key pressed since a mouse press last moved focus, so each check presses one first.

const RING = 'rgb(146, 148, 151)';
const LEVEL = '/levels/eidos-7';

test.use({ viewport: { width: 1280, height: 900 } });

// No site image is needed to see a ring.
test.beforeEach(async ({ context, page }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  await page.route('https://img.stellarbladeguide.com/**', (route) => route.abort());
});

// Open once its h1 shows and nothing more is loading, with the pointer away from the nav's menus,
// which open under a resting pointer, and transitions off, so a ring and its corners read final.
async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.mouse.move(5, 700);
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
}

// Focuses as the keyboard would: a key first, so the scripted focus counts as keyboard focus.
async function keyFocus(target: Locator) {
  await target.page().keyboard.press('Shift');
  await target.focus();
  await expect(target).toBeFocused();
  expect(await target.evaluate((el) => el.matches(':focus-visible')), 'keyboard focus').toBe(true);
}

const ring = (target: Locator) => target.evaluate((el) => {
  const s = getComputedStyle(el);
  return { style: s.outlineStyle, width: s.outlineWidth, colour: s.outlineColor, offset: s.outlineOffset, radius: s.borderTopLeftRadius };
});

const signedIn = async (page: Page, name: string) => {
  const ip = nextTestIp();
  await page.context().setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
  const user = makeUser(readFixtures().token, name);
  await apiRegister(page, user, ip);
  await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
  return { user, ip };
};

test.describe('the ring', () => {
  test('a link draws it, with rounded corners of its own', async ({ page }) => {
    await open(page, '/');
    const link = page.locator('nav').first().getByRole('link', { name: 'Levels', exact: true });
    await keyFocus(link);
    expect(await ring(link)).toEqual({ style: 'solid', width: '2px', colour: RING, offset: '1px', radius: '4px' });
  });

  test('a button draws it', async ({ page }) => {
    await open(page, '/');
    const button = page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true });
    await keyFocus(button);
    expect(await ring(button)).toMatchObject({ style: 'solid', width: '2px', colour: RING, offset: '1px' });
  });

  test('a gallery tile draws it around its own corners, and the image viewer draws it inside its buttons', async ({ page }) => {
    await open(page, LEVEL);
    const tile = page.locator('section article button:has(img)').first();
    await keyFocus(tile);
    expect(await ring(tile)).toEqual({ style: 'solid', width: '2px', colour: RING, offset: '1px', radius: '8px' });

    await page.keyboard.press('Enter');
    const close = page.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toBeVisible();
    await keyFocus(close);
    expect(await ring(close)).toMatchObject({ style: 'solid', width: '2px', colour: RING, offset: '-2px' });
  });

  test('a Contents link draws it inside, where the list would clip it', async ({ page }) => {
    await open(page, LEVEL);
    const entry = page.locator('aside ul ul a[href^="#"]').first();
    await keyFocus(entry);
    expect(await ring(entry)).toMatchObject({ style: 'solid', width: '2px', colour: RING, offset: '-2px' });
  });

  test('a text field keeps its own focus style', async ({ page }) => {
    await open(page, '/login');
    const email = page.getByLabel('Email', { exact: true });
    const border = () => email.evaluate((el) => getComputedStyle(el).borderTopColor);
    const idle = await border();
    await keyFocus(email);
    expect((await ring(email)).style).toBe('none');
    expect(await border(), 'its cyan border').not.toBe(idle);
  });

  test('forced colours keep a button\'s ring solid', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await open(page, '/');
    const button = page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true });
    await keyFocus(button);
    expect(await ring(button)).toMatchObject({ style: 'solid', width: '2px' });
  });

  test('the Manage progress pills wear it on their label, since the radio inside is invisible', async ({ page }) => {
    const { user, ip } = await signedIn(page, 'ringpill');
    try {
      await open(page, '/progress');
      await page.getByRole('button', { name: BULK_COPY.heading }).click();
      const allCycles = page.getByRole('radio', { name: BULK_COPY.cycleAll });
      await keyFocus(allCycles);
      const label = page.locator('label').filter({ has: allCycles });
      expect(await ring(label)).toMatchObject({ style: 'solid', width: '2px', colour: RING, offset: '1px' });
    } finally {
      await apiDeleteUser(page, user, ip);
    }
  });
});

// From the desktop layout up the bar keeps 3px each side, so where the container meets the window's
// edges, just above each breakpoint, the logo's ring and the last control's stay whole: a ring
// reaches 3px past its control. Above that the bar sits where it always has.
test.describe("the navbar's edges", () => {
  // Where the logo sits from the window's left edge, and the bar's last control from its right.
  const edges = (page: Page) => page.evaluate(() => {
    const nav = document.querySelector('nav')!;
    const controls = [...nav.querySelectorAll<HTMLElement>('a[href], button')]
      .filter(el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    return {
      logo: nav.querySelector('a[href="/"]')!.getBoundingClientRect().left,
      last: document.documentElement.clientWidth - Math.max(...controls.map(el => el.getBoundingClientRect().right)),
    };
  });

  for (const who of ['signed out', 'signed in'] as const) {
    test(`${who}, the logo's ring and the last control's stay inside the window just above each breakpoint`, async ({ page }) => {
      const account = who === 'signed in' ? await signedIn(page, 'ringedge') : null;
      try {
        await open(page, '/privacy');
        if (account) await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
        for (const bp of [1024, 1280, 1536]) {
          for (let width = bp; width < bp + 6; width++) {
            await page.setViewportSize({ width, height: 900 });
            const at = await edges(page);
            expect(at.logo, `the logo at ${width}`).toBeGreaterThanOrEqual(3);
            expect(at.last, `the last control at ${width}`).toBeGreaterThanOrEqual(3);
          }
          for (const width of [bp + 6, bp + 100]) {
            await page.setViewportSize({ width, height: 900 });
            expect((await edges(page)).logo, `the logo at ${width}, centred as before`).toBe((width - bp) / 2);
          }
        }
      } finally {
        if (account) await apiDeleteUser(page, account.user, account.ip);
      }
    });
  }
});

test.describe('the headings a link lands on', () => {
  test('draw no ring, and forced colours still outline them', async ({ page }) => {
    await open(page, LEVEL);
    const section = await page.locator('section[id]:has(article[id])').nth(1).getAttribute('id');
    await page.route('**/api/search/**', (route) => route.fulfill({
      json: {
        query: 'xx', total: 1,
        results: [{ kind: 'level', id: 1, title: 'A section', snippet: null, navigation_url: `${LEVEL}#${section}`, score: 4 }],
      },
    }));
    await open(page, '/');
    await page.keyboard.press('Control+k');
    await expect(page.getByPlaceholder('Search…', { exact: true })).toBeFocused();
    await page.keyboard.type('xx');
    const result = page.getByRole('option', { name: /A section/ });
    await expect(result).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    const heading = page.locator(`section#${section} [data-location-heading]`);
    await expect(heading).toBeFocused();
    expect(await heading.evaluate((el) => el.matches(':focus-visible')), 'keyboard focus').toBe(true);
    expect(await ring(heading)).toMatchObject({ style: 'solid', colour: 'rgba(0, 0, 0, 0)' });

    await page.emulateMedia({ forcedColors: 'active' });
    const forced = await ring(heading);
    expect(forced.style).toBe('solid');
    expect(forced.colour, 'an outline forced colours can see').not.toBe('rgba(0, 0, 0, 0)');
  });
});

// The rounded-corner rule must only ever change the ring. Wherever it set a link's, a button's or a
// summary's radius, the control has nothing else the radius would shape: no background, no border,
// no shadow, no clip, and no hover or press background. Read for every one that takes focus.
type Sweep = { checked: number; rounded: number; problems: string[] };
const sweep = (page: Page, within = 'body') => page.evaluate((within) => {
  const result: Sweep = { checked: 0, rounded: 0, problems: [] };
  const root = document.querySelector(within);
  if (!root) return result;
  const controls = [...root.querySelectorAll<HTMLElement>('a[href], button, summary')];
  const radius = (el: HTMLElement) => getComputedStyle(el).borderTopLeftRadius;
  // Each control's radius unfocused: now, or for the one focused now, once focus has moved on.
  const unfocused = new Map<HTMLElement, string>();
  for (const el of controls) if (el !== document.activeElement) unfocused.set(el, radius(el));
  const sides = ['Top', 'Right', 'Bottom', 'Left'] as const;
  const focused = new Map<HTMLElement, { radius: string; found: string[] }>();
  for (const el of controls) {
    el.focus({ preventScroll: true });
    if (document.activeElement !== el || !el.matches(':focus-visible')) continue;
    const s = getComputedStyle(el);
    focused.set(el, {
      radius: s.borderTopLeftRadius,
      found: [
        s.backgroundColor !== 'rgba(0, 0, 0, 0)' && `background ${s.backgroundColor}`,
        s.backgroundImage !== 'none' && 'background image',
        sides.some((side) => s[`border${side}Style`] !== 'none' && s[`border${side}Width`] !== '0px') && 'a border',
        s.boxShadow !== 'none' && 'a shadow',
        (s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.clipPath !== 'none') && 'a clip',
        /(^|\s)(hover|active|group-hover):bg-/.test(el.className) && 'a hover background',
      ].filter((f): f is string => Boolean(f)),
    });
  }
  for (const el of focused.keys()) if (!unfocused.has(el) && el !== document.activeElement) unfocused.set(el, radius(el));
  for (const [el, { radius: r, found }] of focused) {
    result.checked += 1;
    if (unfocused.get(el) === undefined || r === unfocused.get(el)) continue;
    result.rounded += 1;
    if (found.length) {
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40);
      result.problems.push(`${el.tagName.toLowerCase()} "${name}": ${found.join(', ')}`);
    }
  }
  return result;
}, within);

const expectClean = async (page: Page, where: string, within?: string) => {
  const { checked, rounded, problems } = await sweep(page, within);
  expect(checked, `${where}: controls that took keyboard focus`).toBeGreaterThan(0);
  expect(problems, `${where}: ${rounded} rounded by the rule`).toEqual([]);
  return rounded;
};

const panelOf = async (opener: Locator) => `[id="${await opener.getAttribute('aria-controls')}"]`;

test.describe('the rounded corners change only the ring', () => {
  test('on every kind of page, signed out, with each nav menu and the phone menu open', async ({ page }) => {
    for (const url of ['/', '/levels', LEVEL, '/cosmetics/nano-suits', '/walkthroughs/main-story',
      '/walkthroughs/main-story/eye-of-the-hurricane', '/privacy', '/login', '/register', '/no-such-page']) {
      await open(page, url);
      await page.keyboard.press('Shift');
      const rounded = await expectClean(page, url);
      // The navbar's links have no radius of their own, so the rule rounds them on every page.
      expect(rounded, `${url}: controls the rule rounded`).toBeGreaterThan(0);
    }

    await open(page, '/');
    for (const label of ['levels', 'walkthroughs', 'collectibles', 'upgrades', 'cosmetics']) {
      const arrow = page.getByRole('button', { name: `Toggle ${label} menu`, exact: true });
      if (!(await arrow.count())) continue;
      await keyFocus(arrow);
      await page.keyboard.press('Enter');
      await expect(arrow).toHaveAttribute('aria-expanded', 'true');
      await expectClean(page, `the ${label} menu`, await panelOf(arrow));
      await page.keyboard.press('Escape');
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const toggle = page.getByRole('button', { name: 'Toggle menu', exact: true });
    await keyFocus(toggle);
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expectClean(page, 'the phone menu', '#mobile-menu');
  });

  test('signed in, an admin, with the account menu, the bell, a row menu and Manage progress open', async ({ page }) => {
    const fx = readFixtures();
    const ip = nextTestIp();
    await page.context().setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    const target: TestUser = makeUser(fx.token, 'ringrow');
    const admin: TestUser = makeUser(fx.token, 'ringadmin');
    await apiRegister(page, target, ip);
    await apiRegister(page, admin, ip);
    expect(await setUserRole(admin.username, 'admin')).toBe(true);
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    // One notification, so the bell's panel has a row.
    await page.route('**/api/notifications', (route) => route.request().method() === 'GET'
      ? route.fulfill({ json: { unread_count: 1, items: [{
        id: 1, type: 'reply', actor_username: 'someone', label: 'replied to your comment', url: `${LEVEL}#comments`,
        content_type: 'level', content_id: 1, is_read: false, created_at: new Date().toISOString(),
      }] } })
      : route.fallback());
    try {
      for (const url of [LEVEL, '/walkthroughs/main-story/eye-of-the-hurricane', '/settings', '/progress', '/admin']) {
        await open(page, url);
        await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
        await page.keyboard.press('Shift');
        await expectClean(page, `${url}, signed in`);
      }

      await open(page, '/progress');
      await page.getByRole('button', { name: BULK_COPY.heading }).click();
      await page.keyboard.press('Shift');
      await expectClean(page, 'Manage progress');

      const account = page.getByRole('button', { name: 'Account menu' });
      await keyFocus(account);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menu', { name: 'Account menu' }).getByRole('menuitem').first()).toBeFocused();
      await expectClean(page, 'the account menu', '[role="menu"][aria-label="Account menu"]');
      await page.keyboard.press('Escape');

      const bell = page.getByRole('button', { name: /^Notifications/ });
      await keyFocus(bell);
      await page.keyboard.press('Enter');
      await expect(bell).toHaveAttribute('aria-expanded', 'true');
      await expectClean(page, 'the bell', await panelOf(bell));
      await page.keyboard.press('Escape');

      await open(page, '/admin');
      const actions = page.getByRole('button', { name: ADMIN_COPY.actionsFor(target.username), exact: true });
      await keyFocus(actions);
      await page.keyboard.press('Enter');
      const rowMenu = page.getByRole('menu', { name: ADMIN_COPY.actionsFor(target.username), exact: true });
      await expect(rowMenu.getByRole('menuitem').first()).toBeFocused();
      await expectClean(page, 'a row menu', `[role="menu"][aria-label="${ADMIN_COPY.actionsFor(target.username)}"]`);
    } finally {
      await setUserRole(admin.username, 'user');
      await apiDeleteUser(page, admin, ip);
      await apiDeleteUser(page, target, ip);
    }
  });
});
