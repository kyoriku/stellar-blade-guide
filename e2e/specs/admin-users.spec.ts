import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  readFixtures, insertComment, commentRows, deleteFixtureComments, redisClient,
  setUserRole, setUserActive, userRow, insertAccounts, deleteAccounts, type Fixtures,
} from '../helpers/db';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { holdCloseEvent } from '../helpers/dialog';
import { answerHoldingRenders, answerOnBack, dialogFramesWith, holdNext, isHeld, settleInBack } from '../helpers/settle';
import { expectBusyNow, expectBusyPattern, idleBox } from '../helpers/busy';
import { EDGE } from '../helpers/edge';
import { pressHistoryButton } from '../helpers/history';
import { ACTIVATIONS, ringOn } from '../helpers/activation';
import { landsAt, leaveAt, recordHistoryCalls, settle as pastTheQuiet, tabStartsHere } from '../helpers/scroll';
import { ADMIN_COPY } from '../../client/src/constants/adminCopy';
import { CHALLENGE_MESSAGE } from '../../client/src/constants/errorCopy';

// The admin page (/admin): every account, newest first and searchable, with each
// address masked until it is revealed on its own, and roles, deactivation and
// deletion. Admins only: anyone else signed in gets the 404 page, and the server
// checks every request. No route can make an admin, so each test makes its own by
// SQL, as the real one was made. Its targets register first and the admin last, so
// the admin is the newest account and the page's cookie holds its session.

// Join dates and counts are formatted in the browser's locale; pin it.
test.use({ locale: 'en-US' });

let fx: Fixtures;

interface Account extends TestUser {
  ip: string; // its own address, for its registration, its sign-ins and its cleanup
  id: number;
}

// Every account the running test made, swept after it.
let made: Account[] = [];

async function register(page: Page, name: string, email?: string): Promise<Account> {
  const user = makeUser(fx.token, name);
  if (email) user.email = email;
  const ip = nextTestIp();
  await apiRegister(page, user, ip);
  const row = await userRow(user.username);
  const account = { ...user, ip, id: row!.id };
  made.push(account);
  return account;
}

// Registered after its targets, then made an admin by SQL before the page signs in.
async function registerAdmin(page: Page, name = 'admin'): Promise<Account> {
  const admin = await register(page, name);
  expect(await setUserRole(admin.username, 'admin')).toBe(true);
  await page.context().setExtraHTTPHeaders({ [TEST_IP_HEADER]: admin.ip });
  await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
  return admin;
}

// Every refresh key the account has: its session families and their tokens.
async function sessionKeys(uid: number): Promise<string[]> {
  const redis = redisClient();
  try {
    const found: string[] = [];
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `refresh:${uid}:*`, 'COUNT', 200);
      cursor = next;
      found.push(...keys);
    } while (cursor !== '0');
    return found;
  } finally {
    redis.disconnect();
  }
}

// A password sign-in in a cookie jar of its own, so the page keeps the admin's session.
async function signInStatus(request: APIRequestContext, account: Account): Promise<number> {
  const res = await request.post('/api/auth/login', {
    data: { email: account.email, password: account.password },
    headers: { [TEST_IP_HEADER]: account.ip },
  });
  return res.status();
}

type ListedRow = {
  id: number;
  username: string;
  avatar_url: string | null;
  email_masked: string;
  role: string;
  is_active: boolean;
  created_at: string;
};

// A page of the list or a search, newest first.
type ListedPage = { users: ListedRow[]; total: number; page: number; page_size: number };

const ROW_KEYS = ['avatar_url', 'created_at', 'email_masked', 'id', 'is_active', 'role', 'username'];
const PAGE_KEYS = ['page', 'page_size', 'total', 'users'];
// mask_email: the first character of each half and the domain's last label, or *** whole.
const MASKED = /^[^@]\*\*\*@[^@.]\*\*\*\.[^@.]+$|^\*\*\*$/;

// A page of AdminUser rows holds no whole address: none of these accounts', no email
// field, and every row's address in the masked shape. Only ids are printed.
function expectNoWholeAddress(body: string, accounts: Account[]): void {
  for (const account of accounts) {
    expect(body.toLowerCase().includes(account.email.toLowerCase()), `${account.username}'s address is in the answer`).toBe(false);
  }
  const answer = JSON.parse(body) as Record<string, unknown>;
  expect(Object.keys(answer).sort(), 'what a page holds').toEqual(PAGE_KEYS);
  const rows = answer.users as Record<string, unknown>[];
  expect(rows.filter(r => Object.keys(r).sort().join() !== ROW_KEYS.join()).map(r => r.id), 'rows with other fields').toEqual([]);
  expect(rows.filter(r => !MASKED.test(String(r.email_masked))).map(r => r.id), 'rows with an unmasked address').toEqual([]);
}

const usersTable = (page: Page) => page.getByRole('table', { name: ADMIN_COPY.usersHeading, exact: true });
const usersHeading = (page: Page) => page.getByRole('heading', { name: ADMIN_COPY.usersHeading, exact: true });
const rowOf = (page: Page, account: Account) => page.locator(`[data-admin-row="${account.id}"]`);
const cellsOf = (page: Page, account: Account) => rowOf(page, account).getByRole('cell');
const actionsButton = (page: Page, account: Account) =>
  page.getByRole('button', { name: ADMIN_COPY.actionsFor(account.username), exact: true });
const actionsMenu = (page: Page, account: Account) =>
  page.getByRole('menu', { name: ADMIN_COPY.actionsFor(account.username), exact: true });
const menuItem = (page: Page, account: Account, name: string) =>
  actionsMenu(page, account).getByRole('menuitem', { name, exact: true });
const revealButton = (page: Page, account: Account) =>
  page.getByRole('button', { name: ADMIN_COPY.revealFor(account.username), exact: true });
const hideButton = (page: Page, account: Account) =>
  page.getByRole('button', { name: ADMIN_COPY.hideFor(account.username), exact: true });
const searchBox = (page: Page) => page.getByLabel(ADMIN_COPY.searchLabel, { exact: true });
// The count above the list, not the search's lines in the navbar and the phone menu.
const statusLine = (page: Page) => page.locator('p[aria-live="polite"]:not(nav *):not(#mobile-menu *)');
// The page's own announcements: not an open dialog's live region, nor the navbar's.
const announcement = (page: Page) => page.locator('span.sr-only[aria-live="polite"]:not(dialog *):not(nav *)');
// Results are toasts; the toast container is the page's only role="status".
const toast = (page: Page, text: string) => page.getByRole('status').getByText(text, { exact: true });
const pageNotFound = (page: Page) => page.getByRole('heading', { level: 1, name: 'Page Not Found', exact: true });
const walkthroughPath = () => `/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`;
// A comment's own block is its first child; its replies come after.
const ownComment = (page: Page, id: number) => page.locator(`#comment-${id}`).locator(':scope > div').first();

async function gotoAdmin(page: Page, path = '/admin'): Promise<{ rows: ListedRow[]; total: number; pageSize: number; body: string; cacheControl: string }> {
  const listed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/admin/users' && r.request().method() === 'GET');
  await page.goto(path);
  const res = await listed;
  expect(res.status()).toBe(200);
  const body = await res.text();
  await expect(usersTable(page)).toBeVisible();
  const answer = JSON.parse(body) as ListedPage;
  // Every test counts on production's page; ADMIN_PAGE_SIZE in server/.env, for trying the
  // pager by hand, makes it smaller.
  expect(answer.page_size, "production's page of 50 (is ADMIN_PAGE_SIZE set in server/.env?)").toBe(50);
  return { rows: answer.users, total: answer.total, pageSize: answer.page_size, body, cacheControl: res.headers()['cache-control'] ?? '' };
}

// Through the account menu, as an admin goes, with no reload.
async function openAdminFromMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: ADMIN_COPY.navLink, exact: true }).click();
  await expect(usersTable(page)).toBeVisible();
}

const size = (b: { width: number; height: number } | null) => b && { width: b.width, height: b.height };

// Read out but not shown: an sr-only box.
async function visuallyHidden(locator: Locator): Promise<boolean> {
  const b = await locator.boundingBox();
  return b !== null && b.width <= 1 && b.height <= 1;
}

// Space scrolls the page smoothly, and a scrollTo made while that scroll still runs doesn't stop
// it: the page has left the top and stays put for two frames.
const scrolledAndStill = (page: Page) => page.evaluate(() => new Promise<boolean>(resolve => {
  const y = window.scrollY;
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(y > 0 && window.scrollY === y)));
}));

// The row ids the table shows, in its order.
const tableIds = (page: Page) =>
  usersTable(page).locator('[data-admin-row]').evaluateAll(rows => rows.map(r => Number(r.getAttribute('data-admin-row'))));

// The join date as a row shows it, in the browser's own locale and zone.
const joinedText = (page: Page, iso: string) =>
  page.evaluate(d => new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }), iso);

// A reload clears window properties; client-side navigation keeps them.
const markNoReload = (page: Page) =>
  page.evaluate(() => { (window as unknown as { __adminNoReload?: boolean }).__adminNoReload = true; });
const stillNoReload = (page: Page) =>
  page.evaluate(() => (window as unknown as { __adminNoReload?: boolean }).__adminNoReload === true);

/** Two zero-delay task hops, so React has committed what a settled fetch set. */
async function settle(page: Page): Promise<void> {
  for (let i = 0; i < 2; i++) await page.evaluate(() => new Promise<void>(r => setTimeout(r, 0)));
}

// Notes, for every toast that appears, whether a modal dialog was still open: one
// shown under the backdrop would be dimmed and inert.
const watchToasts = (page: Page) =>
  page.evaluate(() => {
    const underModal: boolean[] = [];
    (window as unknown as { __toastsUnderModal: boolean[] }).__toastsUnderModal = underModal;
    new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(() => {
      underModal.push(document.querySelector('dialog[open]') !== null);
    }))).observe(document.querySelector('[role="status"]')!, { childList: true });
  });
const toastsUnderModal = (page: Page) =>
  page.evaluate(() => (window as unknown as { __toastsUnderModal: boolean[] }).__toastsUnderModal);

test.beforeAll(() => {
  fx = readFixtures();
});

test.beforeEach(async ({ context }) => {
  made = [];
  // A private address for anything the page asks before a test names its own.
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test.afterEach(async ({ page }) => {
  await deleteFixtureComments(fx);
  const accounts = made;
  made = [];
  for (const account of accounts) {
    // A plain active account again, so its own deletion route takes it: an admin's is
    // refused, and a deactivated one can't sign in. One the test deleted is gone already.
    await setUserRole(account.username, 'user');
    await setUserActive(account.username, true);
    await apiDeleteUser(page, account, account.ip);
  }
  // Nothing a test made outlives it: no account, and no session in Redis.
  for (const account of accounts) {
    expect(await userRow(account.username), `${account.username} was left behind`).toBeNull();
    expect(await sessionKeys(account.id), `${account.username}'s sessions were left behind`).toEqual([]);
  }
});

test.describe('who reaches the admin page', () => {
  for (const role of ['user', 'moderator'] as const) {
    test(`a ${role} has no Admin link, and /admin is the 404 page with nothing asked of the admin API`, async ({ page }) => {
      const account = await register(page, `not${role}`);
      if (role === 'moderator') expect(await setUserRole(account.username, 'moderator')).toBe(true);
      await page.context().setExtraHTTPHeaders({ [TEST_IP_HEADER]: account.ip });
      await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
      const asked: string[] = [];
      page.on('request', r => {
        const url = new URL(r.url());
        if (url.pathname.startsWith('/api/admin')) asked.push(`${r.method()} ${url.pathname}`);
      });

      await page.goto('/');
      await page.getByRole('button', { name: 'Account menu' }).click();
      await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: ADMIN_COPY.navLink, exact: true })).toHaveCount(0);
      await expect(page.getByRole('link', { name: ADMIN_COPY.navLink, exact: true })).toHaveCount(0);

      // The drawer keeps its single row of buttons.
      await page.setViewportSize({ width: 320, height: 720 });
      await page.getByRole('button', { name: 'Toggle menu' }).click();
      const drawer = page.locator('#mobile-menu');
      await expect(drawer.getByRole('button', { name: 'Sign out' })).toBeVisible();
      const tops = [];
      for (const control of [
        drawer.getByRole('link', { name: 'Progress', exact: true }),
        drawer.getByRole('link', { name: 'Settings', exact: true }),
        drawer.getByRole('button', { name: 'Sign out' }),
      ]) tops.push(Math.round((await control.boundingBox())!.y));
      expect(new Set(tops).size, `one row: ${JSON.stringify(tops)}`).toBe(1);
      await expect(drawer.getByRole('link', { name: ADMIN_COPY.navLink, exact: true })).toHaveCount(0);

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto('/admin');
      await expect(pageNotFound(page)).toBeVisible();
      await expect(page).toHaveTitle('404 Page Not Found | Stellar Blade Guide');
      await expect(page).toHaveURL('/admin');
      await settle(page);
      expect(asked).toEqual([]);
    });
  }

  test('signed out, /admin goes to the login page, which comes back to it once an admin signs in', async ({ page }) => {
    const admin = await register(page, 'loginadmin');
    expect(await setUserRole(admin.username, 'admin')).toBe(true);
    // Signed out: the registration's cookie goes, and with no session hint the page asks nothing.
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ [TEST_IP_HEADER]: admin.ip });
    const asked: string[] = [];
    page.on('request', r => {
      const url = new URL(r.url());
      if (url.pathname.startsWith('/api/admin')) asked.push(`${r.method()} ${url.pathname}`);
    });

    await page.goto('/admin');
    await expect(page).toHaveURL('/login');
    expect(asked).toEqual([]);

    await page.getByLabel('Email').fill(admin.email);
    await page.getByLabel('Password', { exact: true }).fill(admin.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL('/admin');
    await expect(page.getByRole('heading', { level: 1, name: ADMIN_COPY.pageHeading, exact: true })).toBeVisible();
    await expect(usersTable(page)).toBeVisible();
    // The same listener sees the admin's own requests, so the empty list above means none were sent.
    expect(asked).toContain('GET /api/admin/users');
  });

  test("an admin reaches it from the account menu, and at 320px from the drawer's second row", async ({ page }) => {
    await registerAdmin(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Account menu' }).click();
    const settings = page.getByRole('menuitem', { name: 'Settings', exact: true });
    const link = page.getByRole('menuitem', { name: ADMIN_COPY.navLink, exact: true });
    const signOut = page.getByRole('menuitem', { name: 'Sign out' });
    await expect(link).toBeVisible();
    // Between Settings and Sign out.
    const [s, l, o] = [await settings.boundingBox(), await link.boundingBox(), await signOut.boundingBox()];
    expect(s!.y < l!.y && l!.y < o!.y, 'Settings, Admin, Sign out').toBe(true);
    await link.click();
    await expect(page).toHaveURL('/admin');
    await expect(page).toHaveTitle('Admin | Stellar Blade Guide');
    await expect(page.getByRole('heading', { level: 1, name: ADMIN_COPY.pageHeading, exact: true })).toBeVisible();
    await expect(usersTable(page)).toBeVisible();

    // Four buttons don't fit one row at 320px: Progress and Settings, then Admin and Sign out.
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    const drawer = page.locator('#mobile-menu');
    const drawerLink = drawer.getByRole('link', { name: ADMIN_COPY.navLink, exact: true });
    await expect(drawerLink).toBeVisible();
    // Measured in one frame, so the drawer's slide can't move one box and not another.
    const grid = await drawer.evaluate(el => {
      const box = (text: string) => {
        const control = [...el.querySelectorAll('a, button')].find(c => c.textContent?.trim() === text)!;
        const b = control.getBoundingClientRect();
        return { x: Math.round(b.left), y: Math.round(b.top) };
      };
      return { progress: box('Progress'), settings: box('Settings'), admin: box('Admin'), signOut: box('Sign out') };
    });
    expect(grid.progress.y, 'Progress and Settings share the first row').toBe(grid.settings.y);
    expect(grid.admin.y, 'Admin and Sign out share the second row').toBe(grid.signOut.y);
    expect(grid.admin.y).toBeGreaterThan(grid.progress.y);
    expect(grid.admin.x, 'Admin under Progress').toBe(grid.progress.x);
    expect(grid.signOut.x, 'Sign out under Settings').toBe(grid.settings.x);
    await drawerLink.click();
    await expect(page).toHaveURL('/admin');
    await expect(page.getByRole('button', { name: 'Toggle menu' })).toHaveAttribute('aria-expanded', 'false');
    await expect(usersTable(page)).toBeVisible();
  });
});

test.describe('the list', () => {
  interface Expected {
    account: Account;
    status: 'active' | 'deactivated';
    pill?: 'moderator' | 'admin';
    you?: boolean;
  }

  // A regular expression matching the text as written.
  const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

  // As the accessibility tree reads it: four column headers, Actions read out but never
  // shown, and each row exactly four cells in the header's order (the wrappers between
  // a row and its cells are role="none"). From lg the header row shows; below it the
  // header row is read out but hidden, an active row's status likewise, and the date
  // reads "Joined …".
  async function expectTable(page: Page, expected: Expected[], created: Map<number, string>, width: 'desktop' | 'phone') {
    const table = usersTable(page);
    const headers = table.getByRole('columnheader');
    await expect(table.getByRole('row').first(), `${width}: header row`).toMatchAriaSnapshot([
      '- row:',
      '  - /children: equal',
      `  - columnheader "${ADMIN_COPY.columnAccount}"`,
      `  - columnheader "${ADMIN_COPY.columnStatus}"`,
      `  - columnheader "${ADMIN_COPY.columnJoined}"`,
      `  - columnheader "${ADMIN_COPY.columnActions}"`,
    ].join('\n'));
    if (width === 'phone') {
      expect(await visuallyHidden(table.getByRole('row').first()), `${width}: header row read out, not shown`).toBe(true);
    } else {
      for (let i = 0; i < 3; i++) expect(await visuallyHidden(headers.nth(i)), `${width}: header ${i} shown`).toBe(false);
      expect(await visuallyHidden(headers.nth(3).locator('span')), `${width}: Actions header read out, not shown`).toBe(true);
    }
    expect((await tableIds(page)).slice(0, expected.length), `${width}: newest first`).toEqual(expected.map(e => e.account.id));

    for (const e of expected) {
      const name = e.account.username;
      const status = e.status === 'active' ? ADMIN_COPY.statusActive : ADMIN_COPY.statusDeactivated;
      const date = await joinedText(page, created.get(e.account.id)!);
      await expect(rowOf(page, e.account), `${width}: ${name}`).toMatchAriaSnapshot([
        '- row:',
        '  - /children: equal',
        `  - cell /${literally(name)}/`,
        `  - cell "${status}"`,
        `  - cell "${width === 'phone' ? `${ADMIN_COPY.joined} ${date}` : date}"`,
        `  - cell "${e.pill === 'admin' ? ADMIN_COPY.noActions : ADMIN_COPY.actionsFor(name)}"`,
      ].join('\n'));

      const cells = cellsOf(page, e.account);
      for (const pill of [ADMIN_COPY.roleModerator, ADMIN_COPY.roleAdmin]) {
        const shown = (e.pill === 'moderator' && pill === ADMIN_COPY.roleModerator) || (e.pill === 'admin' && pill === ADMIN_COPY.roleAdmin);
        await expect(cells.nth(0).getByText(pill, { exact: true }), `${width}: ${name} ${pill} pill`).toHaveCount(shown ? 1 : 0);
      }
      await expect(cells.nth(0).getByText(ADMIN_COPY.you, { exact: true })).toHaveCount(e.you ? 1 : 0);
      const hidden = width === 'phone' && e.status === 'active';
      expect(await visuallyHidden(cells.nth(1)), `${width}: ${name} status ${hidden ? 'read out, not shown' : 'shown'}`).toBe(hidden);

      if (e.pill === 'admin') {
        await expect(cells.nth(3)).toHaveText(ADMIN_COPY.noActions);
      } else {
        await expect(cells.nth(3).getByRole('button', { name: ADMIN_COPY.actionsFor(name), exact: true })).toBeVisible();
      }
    }
  }

  test('lists every account newest first, as a table at desktop and phone widths, and never sends a whole address', async ({ page }) => {
    const plain = await register(page, 'listplain');
    const mod = await register(page, 'listmod');
    expect(await setUserRole(mod.username, 'moderator')).toBe(true);
    const off = await register(page, 'listoff');
    expect(await setUserActive(off.username, false)).toBe(true);
    const admin = await registerAdmin(page);

    const { rows, total, body, cacheControl } = await gotoAdmin(page);
    expect(cacheControl).toContain('no-store');
    // The admin registered last, then the targets in reverse.
    const mine = [admin, off, mod, plain];
    expect(rows.slice(0, mine.length).map(r => r.id), 'newest first').toEqual(mine.map(a => a.id));
    expectNoWholeAddress(body, mine);
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accounts(total, total.toLocaleString('en-US')));

    const created = new Map(rows.map(r => [r.id, r.created_at]));
    const expected: Expected[] = [
      { account: admin, status: 'active', pill: 'admin', you: true },
      { account: off, status: 'deactivated' },
      { account: mod, status: 'active', pill: 'moderator' },
      { account: plain, status: 'active' },
    ];
    await expectTable(page, expected, created, 'desktop');
    await page.setViewportSize({ width: 375, height: 812 });
    await expectTable(page, expected, created, 'phone');
  });

  test('searches usernames by any part and addresses only whole, in either case', async ({ page }) => {
    const one = await register(page, 'findme1');
    const two = await register(page, 'findme2');
    const admin = await registerAdmin(page, 'searcher');
    const { rows, total } = await gotoAdmin(page);
    const searched = (q: string) => page.waitForResponse(r =>
      new URL(r.url()).pathname === '/api/admin/users/search' && (r.request().postDataJSON() as { q: string }).q === q);

    // Part of a username, in another case, with spaces around it: trimmed before it goes.
    const part = `${fx.token}_FINDME`;
    let answer = searched(part);
    await searchBox(page).fill(`  ${part}  `);
    let res = await answer;
    // A POST, so a typed address stays out of the URL.
    expect(res.request().method()).toBe('POST');
    expect(new URL(res.request().url()).search).toBe('');
    expect(res.headers()['cache-control']).toContain('no-store');
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(2, '2'));
    expect(await tableIds(page)).toEqual([two.id, one.id]);
    expectNoWholeAddress(await res.text(), [one, two, admin]);

    // A whole address matches in any case.
    answer = searched(one.email.toUpperCase());
    await searchBox(page).fill(one.email.toUpperCase());
    res = await answer;
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(1, '1'));
    expect(await tableIds(page)).toEqual([one.id]);
    expectNoWholeAddress(await res.text(), [one, two, admin]);

    // Part of an address matches nothing.
    const partial = one.email.slice(0, one.email.lastIndexOf('.'));
    answer = searched(partial);
    await searchBox(page).fill(partial);
    expect(await (await answer).json()).toMatchObject({ users: [], total: 0, page: 1 });
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.noMatches);
    await expect(usersTable(page)).toHaveCount(0);

    // Clearing the search brings every account back and leaves focus in the box.
    const listed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/admin/users' && r.request().method() === 'GET');
    await page.getByRole('button', { name: ADMIN_COPY.clearSearch, exact: true }).click();
    await expect(searchBox(page)).toBeFocused();
    await expect(searchBox(page)).toHaveValue('');
    const all = (await (await listed).json()) as ListedPage;
    expect([all.users.length, all.total]).toEqual([rows.length, total]);
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accounts(all.total, all.total.toLocaleString('en-US')));
    expect((await tableIds(page)).slice(0, 3)).toEqual([admin.id, two.id, one.id]);
  });

  test('at phone widths the rows stack, the eye sits before the address, and a long address breaks only after the @ or before a dot', async ({ page }) => {
    const plain = await register(page, 'stack');
    const long = await register(page, 'longaddr', `helpful.moderator.account.${fx.token}@example.com`);
    const off = await register(page, 'stackoff');
    expect(await setUserActive(off.username, false)).toBe(true);
    await registerAdmin(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await gotoAdmin(page);

    // Settings' card, padded 16px on phones as the legal pages are.
    const card = page.locator('section').filter({ has: usersHeading(page) });
    const padding = () => card.evaluate(el => {
      const s = getComputedStyle(el);
      return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
    });
    expect(await padding()).toEqual(['16px', '16px', '16px', '16px']);

    // An active row shows no status, though its cell is still read out; a deactivated one shows its pill.
    await expect(cellsOf(page, plain).nth(1)).toHaveAccessibleName(ADMIN_COPY.statusActive);
    expect(await visuallyHidden(cellsOf(page, plain).nth(1)), 'active status read out, not shown').toBe(true);
    await expect(cellsOf(page, off).nth(1).getByText(ADMIN_COPY.statusDeactivated, { exact: true })).toBeVisible();
    expect(await visuallyHidden(cellsOf(page, off).nth(1)), 'deactivated status shown').toBe(false);

    // As in the mock: the pill doesn't make its row taller than an active one, and the
    // dot sits 8px from the pill and from "Joined".
    const heightOf = async (account: Account) => (await rowOf(page, account).boundingBox())!.height;
    expect(await heightOf(off), 'a deactivated row is as tall as an active one').toBe(await heightOf(plain));
    const gaps = await rowOf(page, off).evaluate(row => {
      const pill = row.querySelectorAll('[role="cell"]')[1].querySelector('span')!.getBoundingClientRect();
      const joined = row.querySelectorAll('[role="cell"]')[2];
      const glyph = document.createRange();
      glyph.selectNodeContents(joined.querySelector('span[aria-hidden]')!);
      const dot = glyph.getBoundingClientRect();
      const word = document.createRange();
      word.selectNodeContents(joined.querySelectorAll('span')[1]);
      return { before: dot.left - pill.right, after: word.getBoundingClientRect().left - dot.right };
    });
    for (const [side, gap] of Object.entries(gaps)) {
      expect(gap, `${side} the dot`).toBeGreaterThan(7);
      expect(gap, `${side} the dot`).toBeLessThan(9);
    }
    // The pill's box spills past its 16px line, and the line, which clips sideways for
    // the dot, cuts off neither its top nor its bottom edge.
    const edgesHidden = await rowOf(page, off).evaluate(row => {
      const pill = row.querySelectorAll('[role="cell"]')[1].querySelector('span')!;
      const b = pill.getBoundingClientRect();
      return [b.top + 0.5, b.bottom - 0.5].map(y => document.elementFromPoint(b.left + b.width / 2, y) !== pill);
    });
    expect(edgesHidden, "the pill's top and bottom edges hidden").toEqual([false, false]);

    // The search box keeps room on the right for Clear search only while it shows, so
    // the placeholder has the room otherwise, as in the mock.
    const rightPadding = () => searchBox(page).evaluate(el => getComputedStyle(el).paddingRight);
    expect(await rightPadding()).toBe('12px');
    await searchBox(page).fill('x');
    await expect(page.getByRole('button', { name: ADMIN_COPY.clearSearch, exact: true })).toBeVisible();
    expect(await rightPadding()).toBe('36px');
    await page.getByRole('button', { name: ADMIN_COPY.clearSearch, exact: true }).click();
    await expect(statusLine(page)).toHaveText(/^\d+ accounts?$/);

    // The "…" is the bare icon in a 40px tap area: no border, no fill, its icon on the
    // card's content edge and centred on the name line.
    const dots = await actionsButton(page, plain).evaluate((button, name) => {
      const s = getComputedStyle(button);
      const b = button.getBoundingClientRect();
      const card = button.closest('section')!;
      const c = getComputedStyle(card);
      const contentRight = card.getBoundingClientRect().right - parseFloat(c.borderRightWidth) - parseFloat(c.paddingRight);
      const icon = button.querySelector('svg')!.getBoundingClientRect();
      const row = button.closest('[data-admin-row]')!;
      const nameBox = [...row.querySelectorAll('span')].find(el => el.textContent === name)!.getBoundingClientRect();
      return {
        box: [b.width, b.height],
        border: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth],
        fill: s.backgroundColor,
        offEdge: Math.abs(icon.right - contentRight),
        offCentre: Math.abs((icon.top + icon.bottom) / 2 - (nameBox.top + nameBox.bottom) / 2),
      };
    }, plain.username);
    expect({ box: dots.box, border: dots.border, fill: dots.fill }).toEqual({
      box: [40, 40], border: ['0px', '0px', '0px', '0px'], fill: 'rgba(0, 0, 0, 0)',
    });
    expect(dots.offEdge, 'icon on the content edge').toBeLessThan(1);
    expect(dots.offCentre, 'icon centred on the name line').toBeLessThan(1);

    // The eye alone, before the address: a 28px tap area that stops short of the address.
    const eye = (button: Locator) => button.evaluate(el => {
      const b = el.getBoundingClientRect();
      const icon = el.querySelector('svg')!.getBoundingClientRect();
      const address = el.parentElement!.querySelector(':scope > span')!.getBoundingClientRect();
      return {
        tap: [b.width, b.height], right: b.right, text: (el as HTMLElement).innerText.trim(),
        icon: { x: icon.left, y: icon.top, width: icon.width, right: icon.right },
        addressLeft: address.left,
      };
    });
    const plainEye = await eye(revealButton(page, plain));
    expect({ tap: plainEye.tap, iconWidth: plainEye.icon.width, text: plainEye.text }).toEqual({ tap: [28, 28], iconWidth: 16, text: '' });
    expect(plainEye.icon.right, 'the eye comes first').toBeLessThan(plainEye.addressLeft);
    expect(plainEye.right, 'its tap area stops short of the address').toBeLessThanOrEqual(plainEye.addressLeft);

    // A long address, revealed: it wraps in its own box beside the eye, which stays put,
    // and breaks only after the @ or before a dot, never inside a word.
    const lines = () => hideButton(page, long).evaluate(button => {
      const address = button.parentElement!.querySelector(':scope > span')!;
      const found: { top: number; left: number; text: string }[] = [];
      const walker = document.createTreeWalker(address, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        for (let i = 0; i < text.length; i++) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const b = range.getBoundingClientRect();
          const line = found.find(l => Math.abs(l.top - b.top) < b.height / 2);
          if (line) {
            line.text += text[i];
            line.left = Math.min(line.left, b.left);
          } else {
            found.push({ top: b.top, left: b.left, text: text[i] });
          }
        }
      }
      return found.sort((a, b) => a.top - b.top);
    });
    const domain = long.email.slice(long.email.lastIndexOf('@') + 1);
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 812 });
      const before = await eye(revealButton(page, long));
      await revealButton(page, long).click();
      await expect(hideButton(page, long)).toBeVisible();
      await expect(rowOf(page, long)).toContainText(long.email);
      const after = await eye(hideButton(page, long));
      const moved = Math.max(Math.abs(after.icon.x - before.icon.x), Math.abs(after.icon.y - before.icon.y));
      expect(moved, `${width}: the eye stays put`).toBeLessThan(0.5);

      const shown = await lines();
      const texts = shown.map(l => l.text);
      expect(texts.join(''), `${width}: every character, in order`).toBe(long.email);
      expect(texts.length, `${width}: wraps: ${JSON.stringify(texts)}`).toBeGreaterThan(1);
      for (let i = 1; i < texts.length; i++) {
        expect(texts[i - 1].endsWith('@') || texts[i].startsWith('.'), `${width}: a break inside a word: ${JSON.stringify(texts)}`).toBe(true);
      }
      expect(texts.some(t => t.includes(domain)), `${width}: the domain stays whole: ${JSON.stringify(texts)}`).toBe(true);
      for (const line of shown) expect(line.left, `${width}: wraps beside the eye: ${JSON.stringify(texts)}`).toBeGreaterThan(after.icon.right);

      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}: no sideways scroll`).toBeLessThanOrEqual(0);
      await hideButton(page, long).click();
      await expect(revealButton(page, long)).toBeVisible();
    }

    // The typed Delete dialog sits 16px from the top on phones, where the iOS keyboard
    // can't cover its input.
    await page.setViewportSize({ width: 375, height: 812 });
    await actionsButton(page, plain).click();
    await menuItem(page, plain, ADMIN_COPY.delete).click();
    const typed = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
    await expect(typed.getByLabel(ADMIN_COPY.deleteConfirmLabel(plain.username), { exact: true })).toBeFocused();
    expect((await typed.boundingBox())!.y).toBe(16);
    await typed.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(typed).toHaveCount(0);

    // From md the card's padding is 24px.
    await page.setViewportSize({ width: 1280, height: 812 });
    expect(await padding()).toEqual(['24px', '24px', '24px', '24px']);
  });
});

test.describe('the actions', () => {
  test('from lg, as on phones, the eye alone sits before the address on a 28px tap area', async ({ page }) => {
    const target = await register(page, 'eyewide');
    await registerAdmin(page);
    await gotoAdmin(page);
    const eye = await revealButton(page, target).evaluate(el => {
      const b = el.getBoundingClientRect();
      const icon = el.querySelector('svg')!.getBoundingClientRect();
      const address = el.parentElement!.querySelector(':scope > span')!.getBoundingClientRect();
      return { tap: [b.width, b.height], right: b.right, text: (el as HTMLElement).innerText.trim(), iconWidth: icon.width, iconRight: icon.right, addressLeft: address.left };
    });
    expect({ tap: eye.tap, iconWidth: eye.iconWidth, text: eye.text }).toEqual({ tap: [28, 28], iconWidth: 16, text: '' });
    expect(eye.iconRight, 'the eye comes first').toBeLessThan(eye.addressLeft);
    expect(eye.right, 'its tap area stops short of the address').toBeLessThanOrEqual(eye.addressLeft);
  });

  test("a refused reveal says so in a toast, and the live region lets go of \"Revealing…\"", async ({ page }) => {
    const target = await register(page, 'revealfail');
    await registerAdmin(page);
    await gotoAdmin(page);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/admin/users/${target.id}/email`, async route => {
      await held;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'Internal server error' }) });
    });
    const reveal = revealButton(page, target);
    await reveal.click();
    await expect(announcement(page)).toHaveText(ADMIN_COPY.revealing);
    release();
    await expect(toast(page, ADMIN_COPY.revealError)).toBeVisible();
    await expect(reveal).toHaveAttribute('aria-busy', 'false');
    await expect(announcement(page)).toHaveText('');
  });

  test("Cloudflare's 403 on a reveal asks for nothing again, while the API's own still asks for the session", async ({ page }) => {
    const target = await register(page, 'edge403');
    const admin = await registerAdmin(page);
    await gotoAdmin(page);
    const asked: string[] = [];
    page.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (path === '/api/auth/refresh' || path === '/api/admin/users') asked.push(`${r.method()} ${path}`);
    });
    const reveal = revealButton(page, target);
    // A block or a challenge says nothing about the admin's role: no session refresh, and
    // no list reload, which the API's own 403 brings.
    for (const [what, answer, shown] of [
      ["Cloudflare's block", EDGE.block403, ADMIN_COPY.revealError],
      ["Cloudflare's challenge", EDGE.challenge403, CHALLENGE_MESSAGE],
    ] as const) {
      await page.route(`**/api/admin/users/${target.id}/email`, route => route.fulfill(answer()), { times: 1 });
      await reveal.click();
      await expect(toast(page, shown), what).toBeVisible();
      await expect(reveal, what).toHaveAttribute('aria-busy', 'false');
    }
    await settle(page);
    expect(asked, 'no session refresh, no list reload').toEqual([]);

    // A role lost since sign-in: the API's own 403 asks for the session again, which ends
    // at the 404 page the route guard shows anyone but an admin.
    expect(await setUserRole(admin.username, 'user')).toBe(true);
    await reveal.click();
    await expect(pageNotFound(page)).toBeVisible();
    expect(asked).toContain('POST /api/auth/refresh');
  });

  test('Reveal shows one whole address, answered no-store, until Hide, and each Reveal asks again', async ({ page }) => {
    const target = await register(page, 'reveal');
    const other = await register(page, 'revealother');
    await registerAdmin(page);
    const reveals: string[] = [];
    page.on('request', r => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === `/api/admin/users/${target.id}/email`) reveals.push(r.url());
    });
    await gotoAdmin(page);
    const row = rowOf(page, target);
    await expect(row).toContainText('e***@s***.dev');
    expect(await page.content(), 'no address before Reveal').not.toContain(target.email);

    // Busy while it loads: a spinner in the eye's place, at the same size, and
    // "Revealing…" read out.
    const held = await holdRoute(page, `**/api/admin/users/${target.id}/email`);
    const reveal = revealButton(page, target);
    const answered = page.waitForResponse(r => new URL(r.url()).pathname === `/api/admin/users/${target.id}/email`);
    await expectBusyPattern(reveal, {
      name: ADMIN_COPY.revealFor(target.username), busyText: ADMIN_COPY.revealing, live: announcement(page),
      press: () => reveal.click(), seen: held.seen,
    });
    held.release();
    const res = await answered;
    expect(res.headers()['cache-control']).toContain('no-store');
    expect(await res.json()).toEqual({ id: target.id, email: target.email });

    // The address, and Hide on the same button, which keeps focus. Only the button's
    // name changes where focus is, so the address is read out.
    await expect(row).toContainText(target.email);
    await expect(hideButton(page, target)).toBeFocused();
    await expect(announcement(page)).toHaveText(target.email);
    await expect(rowOf(page, other)).not.toContainText(other.email);
    expect(
      await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })),
      'never stored',
    ).not.toContain(target.email);

    await hideButton(page, target).click();
    await expect(reveal).toBeVisible();
    expect(await page.content(), 'Hide removes it').not.toContain(target.email);

    await reveal.click();
    await expect(row).toContainText(target.email);
    expect(reveals, 'each Reveal asks again').toHaveLength(2);

    // Leaving the page drops it: back again, the row is masked and nothing is asked.
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Account Settings' })).toBeVisible();
    await page.goBack();
    await expect(row).toContainText('e***@s***.dev');
    expect(await page.content()).not.toContain(target.email);
    expect(reveals).toHaveLength(2);
  });

  test("promoting and demoting change the row at once, and the target's comment badge follows without a reload", async ({ page }) => {
    const target = await register(page, 'promo');
    await registerAdmin(page);
    const text = `E2E ${fx.token} promo comment`;
    const commentId = await insertComment(fx, { username: target.username, body: text, postedAt: '2026-01-01T12:00:00Z', changedAt: '2026-01-01T12:00:00Z' });
    const badge = ownComment(page, commentId).getByText(ADMIN_COPY.roleModerator, { exact: true });

    // The thread first, so this tab holds its comments in the cache.
    await page.goto(walkthroughPath());
    await expect(ownComment(page, commentId)).toContainText(text);
    await expect(badge).toHaveCount(0);
    await markNoReload(page);
    await openAdminFromMenu(page);

    const trigger = actionsButton(page, target);
    const idle = await idleBox(trigger);
    const put = await holdRoute(page, `**/api/admin/users/${target.id}/role`);
    const sent = page.waitForRequest(r => new URL(r.url()).pathname === `/api/admin/users/${target.id}/role`);
    await trigger.click();
    await menuItem(page, target, ADMIN_COPY.makeModerator).click();
    const request = await sent;
    expect([request.method(), request.postDataJSON()]).toEqual(['PUT', { role: 'moderator' }]);
    await put.seen;
    // Busy: a spinner in the "…"'s place, at the same size, with focus, and "Saving…"
    // read out.
    await expectBusyNow(trigger, idle, { name: ADMIN_COPY.actionsFor(target.username), busyText: ADMIN_COPY.saving, live: announcement(page) });
    await expect(trigger).toBeFocused();
    // A busy button ignores presses.
    await trigger.click();
    await expect(actionsMenu(page, target)).toHaveCount(0);
    put.release();

    await expect(rowOf(page, target).getByText(ADMIN_COPY.roleModerator, { exact: true })).toBeVisible();
    await expect(announcement(page)).toHaveText(ADMIN_COPY.nowModerator(target.username));
    await expect(trigger).toHaveAttribute('aria-busy', 'false');
    expect((await userRow(target.username))!.role).toBe('moderator');

    // Back to the thread with no reload: the comment carries the badge.
    await page.goBack();
    await expect(page).toHaveURL(walkthroughPath());
    expect(await stillNoReload(page)).toBe(true);
    await expect(badge).toBeVisible();

    await page.goForward();
    await expect(usersTable(page)).toBeVisible();
    await actionsButton(page, target).click();
    await expect(menuItem(page, target, ADMIN_COPY.makeModerator)).toHaveCount(0);
    await menuItem(page, target, ADMIN_COPY.removeModerator).click();
    await expect(announcement(page)).toHaveText(ADMIN_COPY.noLongerModerator(target.username));
    await expect(rowOf(page, target).getByText(ADMIN_COPY.roleModerator, { exact: true })).toHaveCount(0);
    expect((await userRow(target.username))!.role).toBe('user');

    await page.goBack();
    await expect(page).toHaveURL(walkthroughPath());
    expect(await stillNoReload(page)).toBe(true);
    await expect(ownComment(page, commentId)).toContainText(text);
    await expect(badge).toHaveCount(0);
  });

  test('deactivating asks first and ends every session, and Reactivate brings the account back', async ({ page, request }) => {
    const target = await register(page, 'deact');
    await registerAdmin(page);
    // The registration signed the target in, and that session is live.
    expect(await sessionKeys(target.id)).not.toEqual([]);
    await gotoAdmin(page);
    const trigger = actionsButton(page, target);
    const status = cellsOf(page, target).nth(1);
    await expect(status).toHaveText(ADMIN_COPY.statusActive);

    // The dialog asks first. Cancel changes nothing and gives focus back to the button.
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deactivateTitle, exact: true });
    await trigger.click();
    await menuItem(page, target, ADMIN_COPY.deactivate).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleDescription(ADMIN_COPY.deactivateBody(target.username));
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect((await userRow(target.username))!.isActive).toBe(true);

    await trigger.click();
    await menuItem(page, target, ADMIN_COPY.deactivate).click();
    // Busy: a spinner in place of its label, at its size, and "Deactivating…" read out.
    const deactivate = dialog.getByRole('button', { name: ADMIN_COPY.deactivate, exact: true });
    const activeHeld = await holdRoute(page, `**/api/admin/users/${target.id}/active`);
    await expectBusyPattern(deactivate, {
      name: ADMIN_COPY.deactivate, busyText: ADMIN_COPY.deactivating, live: dialog.locator('[aria-live="polite"]'),
      press: () => deactivate.click(), seen: activeHeld.seen,
    });
    activeHeld.release();
    await expect(dialog).toHaveCount(0);
    await expect(status).toHaveText(ADMIN_COPY.statusDeactivated);
    await expect(trigger).toBeFocused();
    await expect(announcement(page)).toHaveText(ADMIN_COPY.isDeactivated(target.username));
    expect((await userRow(target.username))!.isActive).toBe(false);
    expect(await sessionKeys(target.id), 'signed out everywhere').toEqual([]);
    expect(await signInStatus(request, target), "and can't sign in").toBe(401);

    // Reactivate runs at once, with no dialog.
    await trigger.click();
    await menuItem(page, target, ADMIN_COPY.reactivate).click();
    await expect(status).toHaveText(ADMIN_COPY.statusActive);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(announcement(page)).toHaveText(ADMIN_COPY.activeAgain(target.username));
    await expect(trigger).toBeFocused();
    expect((await userRow(target.username))!.isActive).toBe(true);
    expect(await signInStatus(request, target), 'signs in again').toBe(200);
  });

  test('deleting a deactivated account takes its exact username, refuses every way out while it runs, and erases its comments', async ({ page }) => {
    const target = await register(page, 'delete');
    // Deactivated behind the app's back, so its owner couldn't delete it, and its session stays.
    expect(await setUserActive(target.username, false)).toBe(true);
    const admin = await registerAdmin(page);
    const text = `E2E ${fx.token} delete comment`;
    const replyText = `E2E ${fx.token} delete reply`;
    const parent = await insertComment(fx, { username: target.username, body: text, postedAt: '2026-01-01T12:00:00Z', changedAt: '2026-01-01T13:00:00Z' });
    const reply = await insertComment(fx, { username: admin.username, body: replyText, parentId: parent, postedAt: '2026-01-02T12:00:00Z', changedAt: '2026-01-02T13:00:00Z' });
    const before = await commentRows([parent, reply]);
    expect(await sessionKeys(target.id)).not.toEqual([]);

    // The thread first, so this tab holds the comment's text in its cache.
    await page.goto(walkthroughPath());
    await expect(ownComment(page, parent)).toContainText(text);
    await markNoReload(page);
    await openAdminFromMenu(page);
    await expect(cellsOf(page, target).nth(1)).toHaveText(ADMIN_COPY.statusDeactivated);
    // Its address revealed first, and so read out: the delete takes it off the page,
    // live region included.
    await revealButton(page, target).click();
    await expect(announcement(page)).toHaveText(target.email);
    const deletes: string[] = [];
    page.on('request', r => {
      if (r.method() === 'DELETE' && new URL(r.url()).pathname.startsWith('/api/admin/')) deletes.push(r.url());
    });

    await actionsButton(page, target).click();
    await menuItem(page, target, ADMIN_COPY.delete).click();
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
    await expect(dialog).toHaveAccessibleDescription(ADMIN_COPY.deleteBody(target.username));
    const input = dialog.getByLabel(ADMIN_COPY.deleteConfirmLabel(target.username), { exact: true });
    const confirm = dialog.getByRole('button', { name: ADMIN_COPY.delete, exact: true });
    await expect(input).toBeFocused();
    await expect(confirm).toHaveAttribute('aria-disabled', 'true');

    // Another case isn't the username: Enter and a press are both refused.
    await input.fill(target.username.toUpperCase());
    await input.press('Enter');
    await confirm.click({ force: true });
    await expect(confirm).toHaveAttribute('aria-disabled', 'true');
    await expect(dialog).toBeVisible();
    await input.fill(target.username);
    await expect(confirm).toHaveAttribute('aria-disabled', 'false');
    expect(deletes, 'nothing sent before an exact match').toEqual([]);

    // Enter submits. Busy: a spinner in place of its label, at its size, and "Deleting…"
    // read out; every way out is refused while it runs.
    const held = await holdRoute(page, `**/api/admin/users/${target.id}`);
    await expectBusyPattern(confirm, {
      name: ADMIN_COPY.delete, busyText: ADMIN_COPY.deleting, live: dialog.locator('[aria-live="polite"]'),
      press: () => input.press('Enter'), seen: held.seen,
    });
    // closedby="none" would also stop Android's back gesture closing it.
    await expect(dialog).not.toHaveAttribute('closedby', 'none');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    // aria-disabled buttons still take presses (the handler refuses them), but
    // Playwright waits for them to enable, so these clicks are forced.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click({ force: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click({ force: true });
    await expect(dialog).toBeVisible();
    await page.mouse.click(5, 5); // the backdrop
    await expect(dialog).toBeVisible();

    // The toast waits for the dialog to close; the row goes and the heading takes focus.
    await watchToasts(page);
    held.release();
    await expect(toast(page, ADMIN_COPY.deleted(target.username))).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(await toastsUnderModal(page), 'one toast, shown after the dialog closed').toEqual([false]);
    await expect(rowOf(page, target)).toHaveCount(0);
    await expect(usersHeading(page)).toBeFocused();
    expect(deletes).toHaveLength(1);
    expect(await page.content(), 'the address left with the row').not.toContain(target.email);

    // Stored: the account and its sessions are gone; its comment is erased, its time kept.
    expect(await userRow(target.username)).toBeNull();
    expect(await sessionKeys(target.id)).toEqual([]);
    const after = await commentRows([parent, reply]);
    expect(after.get(parent)).toEqual({ ...before.get(parent)!, userId: null, isDeleted: true, body: '[deleted]' });
    expect(after.get(reply)).toEqual(before.get(reply));

    // Back to the thread with no reload: "[deleted]", not the text this tab held.
    await page.goBack();
    await expect(page).toHaveURL(walkthroughPath());
    expect(await stillNoReload(page)).toBe(true);
    await expect(ownComment(page, parent).locator('p', { hasText: '[deleted]' })).toBeVisible();
    await expect(ownComment(page, reply)).toContainText(replyText);
    await expect(page.getByText(text)).toHaveCount(0);
  });

  test('a delete dialog the browser closes mid-delete leaves the row showing it, and the result still lands', async ({ page }) => {
    const target = await register(page, 'forced');
    await registerAdmin(page);
    await gotoAdmin(page);
    const trigger = actionsButton(page, target);
    const idle = await idleBox(trigger);
    await trigger.click();
    await menuItem(page, target, ADMIN_COPY.delete).click();
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
    await dialog.getByLabel(ADMIN_COPY.deleteConfirmLabel(target.username), { exact: true }).fill(target.username);
    const held = await holdRoute(page, `**/api/admin/users/${target.id}`);
    await dialog.getByRole('button', { name: ADMIN_COPY.delete, exact: true }).click();
    await held.seen;

    // Chrome's close watcher can force a close on a repeated Escape or back gesture;
    // headless Chromium never does, so the test closes it the same way.
    await dialog.evaluate(d => (d as HTMLDialogElement).close());
    await expect(dialog).toHaveCount(0);
    // The row's button carries on showing it, the same way, and the page reads it out.
    await expectBusyNow(trigger, idle, { name: ADMIN_COPY.actionsFor(target.username), busyText: ADMIN_COPY.deleting, live: announcement(page) });
    await trigger.click();
    await expect(actionsMenu(page, target)).toHaveCount(0);

    // The heading shows as the delete lands. The click on Delete can scroll the page while the menu
    // slides in, and out of sight the heading wouldn't take focus.
    await page.evaluate(() => window.scrollTo(0, 0));
    held.release();
    await expect(toast(page, ADMIN_COPY.deleted(target.username))).toBeVisible();
    await expect(rowOf(page, target)).toHaveCount(0);
    await expect(usersHeading(page)).toBeFocused();
    expect(await userRow(target.username)).toBeNull();
  });

  test('a delete still out when Back leaves the page shows its toast once it lands', async ({ page }) => {
    const target = await register(page, 'leaving');
    await registerAdmin(page);
    // From the home page through the account menu, so Back stays in the app.
    await page.goto('/');
    await openAdminFromMenu(page);
    await actionsButton(page, target).click();
    await menuItem(page, target, ADMIN_COPY.delete).click();
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
    await dialog.getByLabel(ADMIN_COPY.deleteConfirmLabel(target.username), { exact: true }).fill(target.username);
    const held = await holdRoute(page, `**/api/admin/users/${target.id}`);
    await dialog.getByRole('button', { name: ADMIN_COPY.delete, exact: true }).click();
    await held.seen;

    // Back renders the home page inside its popstate event, which takes the admin page, and the
    // dialog with it, before the dialog's own close runs.
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/');
    await expect(usersTable(page), 'the admin page has gone').toHaveCount(0);
    held.release();
    await expect(toast(page, ADMIN_COPY.deleted(target.username))).toBeVisible();
    expect(await userRow(target.username)).toBeNull();
  });

  // From the home page through the account menu, so Back stays in the app, with the delete held
  // (helpers/settle.ts).
  async function holdDeleteFromHome(page: Page, target: Account) {
    await settleInBack(page);
    await page.goto('/');
    await openAdminFromMenu(page);
    await actionsButton(page, target).click();
    await menuItem(page, target, ADMIN_COPY.delete).click();
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
    await dialog.getByLabel(ADMIN_COPY.deleteConfirmLabel(target.username), { exact: true }).fill(target.username);
    await holdNext(page, 'DELETE', `/api/admin/users/${target.id}`);
    await dialog.getByRole('button', { name: ADMIN_COPY.delete, exact: true }).click();
    await expect.poll(() => isHeld(page)).toBe(true);
  }

  async function goBackHome(page: Page) {
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/');
  }

  test('a delete that fails just before Back leaves the page says so in a toast, which the dialog never showed', async ({ page }) => {
    const target = await register(page, 'failback');
    await registerAdmin(page);
    await holdDeleteFromHome(page, target);
    // Inside Back's own task, before the home page renders.
    await answerOnBack(page, 500);
    await goBackHome(page);
    expect(await isHeld(page), 'answered in Back').toBe(false);
    await expect(toast(page, ADMIN_COPY.deleteError)).toBeVisible();
    expect(await dialogFramesWith(page, ADMIN_COPY.deleteError), 'no frame painted it in the dialog').toBe(0);
    expect(await userRow(target.username)).not.toBeNull();
  });

  test('a delete that goes through just before Back leaves the page, with its render still to come, says so in a toast', async ({ page }) => {
    const target = await register(page, 'okback');
    await registerAdmin(page);
    await holdDeleteFromHome(page, target);
    await answerHoldingRenders(page, 204);
    await goBackHome(page);
    await expect(toast(page, ADMIN_COPY.deleted(target.username))).toBeVisible();
  });

  test('a delete that fails shows its error in the dialog, or in a toast as the browser closes it', async ({ page }) => {
    const target = await register(page, 'failing');
    await registerAdmin(page);
    await gotoAdmin(page);
    await actionsButton(page, target).click();
    await menuItem(page, target, ADMIN_COPY.delete).click();
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
    await dialog.getByLabel(ADMIN_COPY.deleteConfirmLabel(target.username), { exact: true }).fill(target.username);
    // The first try fails at once; the second is held, then fails.
    let tries = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let arrived!: () => void;
    const seen = new Promise<void>(resolve => { arrived = resolve; });
    await page.route(`**/api/admin/users/${target.id}`, async route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      if (++tries > 1) {
        arrived();
        await gate;
      }
      await route.fulfill({ status: 500, json: { detail: 'Internal server error' } });
    });
    const confirm = dialog.getByRole('button', { name: ADMIN_COPY.delete, exact: true });

    // With the dialog open, the error shows there, and only there.
    await confirm.click();
    await expect(dialog.getByRole('alert')).toHaveText(ADMIN_COPY.deleteError);
    expect(await toast(page, ADMIN_COPY.deleteError).count(), 'no toast while the dialog shows it').toBe(0);

    await confirm.click();
    await seen;

    // As Chrome's close watcher does: the dialog closes at once, and the failure lands before its
    // close event.
    const letGo = await holdCloseEvent(page);
    await page.locator('dialog').evaluate(d => (d as HTMLDialogElement).close());
    expect(await page.evaluate(() => document.body.style.overflow), 'still mounted').toBe('hidden');
    release();
    await expect(toast(page, ADMIN_COPY.deleteError)).toBeVisible();
    await letGo();
    await expect.poll(() => page.evaluate(() => document.body.style.overflow), 'the dialog has gone').not.toBe('hidden');
    await expect(rowOf(page, target)).toBeVisible();
    expect(await userRow(target.username)).not.toBeNull();
  });

  test("admin accounts, the admin's own included, have no actions, and Settings won't delete one", async ({ page, request }) => {
    const other = await register(page, 'otheradmin');
    expect(await setUserRole(other.username, 'admin')).toBe(true);
    const admin = await registerAdmin(page);
    await gotoAdmin(page);
    for (const [account, you] of [[admin, true], [other, false]] as const) {
      const cells = cellsOf(page, account);
      await expect(cells.nth(0).getByText(ADMIN_COPY.roleAdmin, { exact: true })).toBeVisible();
      await expect(cells.nth(0).getByText(ADMIN_COPY.you, { exact: true })).toHaveCount(you ? 1 : 0);
      await expect(cells.nth(3)).toHaveText(ADMIN_COPY.noActions);
      // No Reveal and no "…".
      await expect(rowOf(page, account).getByRole('button')).toHaveCount(0);
    }

    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Danger Zone', exact: true })).toBeVisible();
    await expect(page.getByText(ADMIN_COPY.settingsRefusal, { exact: true })).toBeVisible();
    await expect(page.getByLabel(`Type ${admin.username} to confirm`, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete my account', exact: true })).toHaveCount(0);

    // The server refuses it too, before it signs anyone out.
    const login = await request.post('/api/auth/login', {
      data: { email: admin.email, password: admin.password },
      headers: { [TEST_IP_HEADER]: admin.ip },
    });
    expect(login.status()).toBe(200);
    const { access_token } = (await login.json()) as { access_token: string };
    const refused = await request.delete('/api/users/me', {
      headers: { Authorization: `Bearer ${access_token}`, [TEST_IP_HEADER]: admin.ip },
    });
    expect([refused.status(), ((await refused.json()) as { detail: string }).detail]).toEqual([403, ADMIN_COPY.settingsRefusal]);
    expect((await userRow(admin.username))!.role).toBe('admin');
    expect(await sessionKeys(admin.id)).not.toEqual([]);
  });

  test("a row's menu works from the keyboard as a menu button does, and gives focus back after its dialog", async ({ page }) => {
    const target = await register(page, 'keys');
    await registerAdmin(page);
    await gotoAdmin(page);
    const trigger = actionsButton(page, target);
    const menu = actionsMenu(page, target);
    const item = (name: string) => menuItem(page, target, name);
    await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).not.toHaveAttribute('aria-controls', /./);

    // Enter opens it on the first item.
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(item(ADMIN_COPY.makeModerator)).toBeFocused();
    // In forced colors the focused item's outline sits inside it, where the panel's
    // overflow-hidden can't clip its sides.
    await page.emulateMedia({ forcedColors: 'active' });
    expect(await item(ADMIN_COPY.makeModerator).evaluate(el => {
      const s = getComputedStyle(el);
      return [s.outlineStyle, s.outlineWidth, s.outlineOffset];
    })).toEqual(['solid', '2px', '-4px']);
    await page.emulateMedia({ forcedColors: 'none' });
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(trigger).toHaveAttribute('aria-controls', (await menu.getAttribute('id'))!);
    await expect(menu.getByRole('menuitem')).toHaveText([ADMIN_COPY.makeModerator, ADMIN_COPY.deactivate, ADMIN_COPY.delete]);
    await expect(menu.getByRole('separator')).toHaveCount(1);
    // The username names the row the menu acts on, outside the menu itself.
    await expect(menu).not.toContainText(target.username);

    // The arrows wrap; Home and End jump to the ends.
    for (const [key, name] of [
      ['ArrowDown', ADMIN_COPY.deactivate],
      ['ArrowDown', ADMIN_COPY.delete],
      ['ArrowDown', ADMIN_COPY.makeModerator],
      ['ArrowUp', ADMIN_COPY.delete],
      ['Home', ADMIN_COPY.makeModerator],
      ['End', ADMIN_COPY.delete],
    ] as const) {
      await page.keyboard.press(key);
      await expect(item(name), key).toBeFocused();
    }
    // Escape closes it and gives focus back to the button.
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Up opens it on the last item, Down on the first.
    await page.keyboard.press('ArrowUp');
    await expect(item(ADMIN_COPY.delete)).toBeFocused();
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowDown');
    await expect(item(ADMIN_COPY.makeModerator)).toBeFocused();
    // Tab closes it and lets focus move on.
    await page.keyboard.press('Tab');
    await expect(menu).toHaveCount(0);
    await expect(trigger).not.toBeFocused();
    // Space opens it too; Shift+Tab closes it with focus on the button.
    await trigger.focus();
    await page.keyboard.press('Space');
    await expect(item(ADMIN_COPY.makeModerator)).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    // A press outside closes it.
    await trigger.click();
    await expect(menu).toBeVisible();
    await page.getByRole('heading', { level: 1, name: ADMIN_COPY.pageHeading, exact: true }).click();
    await expect(menu).toHaveCount(0);
    // A press on the panel's own header, or between items, keeps focus in the menu, so
    // its keys still work.
    await trigger.click();
    await expect(item(ADMIN_COPY.makeModerator)).toBeFocused();
    await menu.locator('xpath=..').getByText(target.username, { exact: true }).click();
    await expect(item(ADMIN_COPY.makeModerator)).toBeFocused();
    await menu.getByRole('separator').click({ force: true });
    await expect(item(ADMIN_COPY.makeModerator)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(ADMIN_COPY.deactivate)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Choosing an item closes the menu, and the dialog it opens gives focus back.
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(item(ADMIN_COPY.deactivate)).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deactivateTitle, exact: true });
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await expect(menu).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect((await userRow(target.username))!.isActive).toBe(true);
  });

  test('a list that fails to load keeps its error and focus while Try again runs, and the heading takes focus once it loads', async ({ page }) => {
    await register(page, 'retry');
    await registerAdmin(page);
    // Each load fails as `mode` says (dev's StrictMode asks twice on the first visit)
    // until it is 'pass'. Then a load reaches the hold below, registered first so the
    // failing route falls back to it, and the server answers it once released.
    const held = await holdRoute(page, '**/api/admin/users');
    let mode: 'fail' | 'offline' | 'pass' = 'fail';
    let asked = 0;
    await page.route('**/api/admin/users', async route => {
      asked++;
      if (mode === 'pass') return route.fallback();
      if (mode === 'offline') return route.abort('internetdisconnected');
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'Internal server error' }) });
    });
    await page.goto('/admin');
    const alert = page.getByRole('alert');
    const tryAgain = alert.getByRole('button', { name: ADMIN_COPY.tryAgain, exact: true });
    await expect(alert).toContainText(ADMIN_COPY.loadError);
    // Every change to the polite region, in order.
    await announcement(page).evaluate(el => {
      const w = window as unknown as { liveLog: string[] };
      w.liveLog = [];
      new MutationObserver(() => w.liveLog.push(el.textContent ?? '')).observe(el, { childList: true, characterData: true, subtree: true });
    });
    const liveLog = () => page.evaluate(() => (window as unknown as { liveLog: string[] }).liveLog);

    // A retry that fails with the same words leaves the box, and focus, where they
    // were, and the words are read out again, every time: the region reads "Loading
    // accounts…" first.
    await tryAgain.focus();
    const sameTwice = [
      [ADMIN_COPY.loading, ADMIN_COPY.loadError],
      [ADMIN_COPY.loading, ADMIN_COPY.loadError, ADMIN_COPY.loading, ADMIN_COPY.loadError],
    ];
    for (const expected of sameTwice) {
      const before = asked;
      await page.keyboard.press('Enter');
      await expect.poll(liveLog).toEqual(expected);
      await expect(tryAgain).toBeFocused();
      expect(asked, 'the retry asked again').toBe(before + 1);
    }

    // One that fails with new words: the alert reads them out itself, so the polite
    // region doesn't say them a second time, and lets "Loading accounts…" go.
    mode = 'offline';
    await page.keyboard.press('Enter');
    await expect(alert).not.toContainText(ADMIN_COPY.loadError);
    await expect(tryAgain).toBeFocused();
    await expect.poll(liveLog).toEqual([
      ADMIN_COPY.loading, ADMIN_COPY.loadError, ADMIN_COPY.loading, ADMIN_COPY.loadError, ADMIN_COPY.loading, '',
    ]);

    // While a retry runs, the box stays, at its size, with a spinner in the pressed
    // button, which keeps focus. A second press changes nothing: the box and focus
    // checks are what pin the page's guard, since TanStack would send no second
    // request for it anyway.
    mode = 'pass';
    const idle = size(await alert.boundingBox());
    const before = asked;
    await expectBusyPattern(tryAgain, {
      name: ADMIN_COPY.tryAgain, busyText: ADMIN_COPY.loading, live: announcement(page),
      press: () => page.keyboard.press('Enter'), seen: held.seen,
    });
    expect(size(await alert.boundingBox())).toEqual(idle);
    await page.keyboard.press('Enter');
    await expect(alert).toBeVisible();
    await expect(tryAgain).toBeFocused();
    await expect(tryAgain).toHaveAttribute('aria-busy', 'true');
    expect(asked, 'one request for the two presses').toBe(before + 1);
    await expect(usersTable(page)).toHaveCount(0);

    // Once it loads, the box goes, the Users heading takes focus, and the live region
    // lets go of "Loading accounts…".
    held.release();
    await expect(usersTable(page)).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(usersHeading(page)).toBeFocused();
    await expect(announcement(page)).toHaveText('');
  });

  test('a list the edge challenges says to reload, and Try again reloads the page', async ({ page }) => {
    await register(page, 'challenged');
    await registerAdmin(page);
    let pass = false;
    await page.route('**/api/admin/users', route => (pass ? route.fallback() : route.fulfill(EDGE.challenge403())));
    await page.goto('/admin');
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(CHALLENGE_MESSAGE);
    // Only a page load passes a challenge, so Try again makes one.
    pass = true;
    await markNoReload(page);
    await alert.getByRole('button', { name: ADMIN_COPY.tryAgain, exact: true }).click();
    await expect(usersTable(page)).toBeVisible();
    expect(await stillNoReload(page), 'a new document').toBe(false);
  });

  test('a search still runs after a refresh that failed for a moment dropped the session token', async ({ page }) => {
    const target = await register(page, 'tokenless');
    await registerAdmin(page);
    // A clock of the page's own, so the token can grow old enough for a returning tab
    // to refresh it (ten minutes); it runs at the normal rate otherwise.
    await page.clock.install();
    await gotoAdmin(page);
    // That refresh fails for a moment (a 503): the page keeps the signed-in admin, but
    // drops the token.
    await page.route('**/api/auth/refresh', route => route.fulfill({
      status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Service unavailable' }),
    }), { times: 1 });
    const failed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/refresh' && r.status() === 503);
    await page.clock.fastForward('11:00');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await failed;

    // A search then runs, refreshing first, rather than waiting for a token for good.
    await searchBox(page).fill(target.username);
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(1, '1'));
    await expect(rowOf(page, target)).toBeVisible();
  });

  test("a 50-character username wraps in the delete dialog, in its toast and in Settings' own delete label", async ({ page }) => {
    // Letters with nowhere to break, as long as the username rule allows.
    const prefix = `e2e_${fx.token}_`;
    const long = await register(page, 'w'.repeat(50 - prefix.length));
    expect(long.username).toHaveLength(50);
    const overflow = (locator: Locator) => locator.evaluate(el => el.scrollWidth - el.clientWidth);

    // Settings, signed in as that account (the last one registered), on a phone.
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/settings');
    const settingsLabel = page.locator('label').filter({ hasText: long.username });
    await expect(settingsLabel).toBeVisible();
    expect(await overflow(settingsLabel), 'Settings label').toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'Settings: no sideways scroll').toBeLessThanOrEqual(0);

    await registerAdmin(page);
    await gotoAdmin(page);
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      await actionsButton(page, long).click();
      await menuItem(page, long, ADMIN_COPY.delete).click();
      const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
      const input = dialog.getByLabel(ADMIN_COPY.deleteConfirmLabel(long.username), { exact: true });
      await expect(input).toBeFocused();
      expect(await overflow(dialog), `${width}: the dialog`).toBeLessThanOrEqual(0);
      expect(await overflow(dialog.locator('label')), `${width}: its label`).toBeLessThanOrEqual(0);
      expect(await overflow(dialog.locator('p').first()), `${width}: its message`).toBeLessThanOrEqual(0);
      if (width === 375) {
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        continue;
      }
      await input.fill(long.username);
      await dialog.getByRole('button', { name: ADMIN_COPY.delete, exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
    // The toast wraps the name inside the screen.
    const shown = toast(page, ADMIN_COPY.deleted(long.username));
    await expect(shown).toBeVisible();
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 812 });
      const right = await shown.evaluate(el => el.getBoundingClientRect().right);
      expect(right, `${width}: the toast's text inside the screen`).toBeLessThanOrEqual(width);
    }
    expect(await userRow(long.username)).toBeNull();
  });
});

// The bar's search, opened by Ctrl+K from an item in a row's menu, which closes as
// focus leaves it: Escape gives focus to the row's button while that is on screen,
// and otherwise to the Search button.
test.describe('Escape after Ctrl+K from a row menu', () => {
  // Desktop, and short enough for the page to scroll a row's button away.
  test.use({ viewport: { width: 1280, height: 520 } });

  const barSearchBox = (page: Page) => page.getByPlaceholder('Search…', { exact: true });
  const searchButton = (page: Page) => page.getByRole('button', { name: 'Search (Ctrl+K)', exact: true });

  for (const [where, takesFocus] of [
    ['left on screen', "the row's button"],
    ['scrolled off screen', 'the Search button'],
    ['scrolled under the navbar', 'the Search button'],
  ] as const) {
    test(`Escape after Ctrl+K from a row's menu, its button ${where}, gives focus to ${takesFocus}`, async ({ page }) => {
      // Older accounts first: the target's row comes second, under the admin's, with rows below it
      // to scroll it away by.
      for (let i = 0; i < 5; i++) await register(page, `rowpad${i}`);
      const target = await register(page, 'rowmenu');
      await registerAdmin(page);
      await gotoAdmin(page);
      const trigger = actionsButton(page, target);
      // Away from the nav's menus, which open under a resting pointer; the wheel scrolls
      // the page here.
      await page.mouse.move(5, 400);
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(menuItem(page, target, ADMIN_COPY.makeModerator)).toBeFocused();
      await page.keyboard.press('Control+k');
      await expect(barSearchBox(page)).toBeFocused();
      await expect(actionsMenu(page, target), 'the row menu closed as focus left it').toHaveCount(0);
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');

      const barBottom = await barSearchBox(page).evaluate(el => el.closest('nav')!.getBoundingClientRect().bottom);
      const place = () => trigger.evaluate(el => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, windowBottom: window.innerHeight };
      });
      if (where === 'scrolled off screen') {
        await page.mouse.wheel(0, 3000);
        await expect.poll(async () => (await place()).bottom, "the row's button, above the window").toBeLessThan(0);
      } else if (where === 'scrolled under the navbar') {
        // Its middle to the navbar's.
        const { top, bottom } = await place();
        await page.mouse.wheel(0, Math.round((top + bottom - barBottom) / 2));
        await expect.poll(async () => {
          const now = await place();
          return now.top >= 0 && now.bottom <= barBottom;
        }, "the row's button, under the navbar").toBe(true);
      } else {
        const { top, bottom, windowBottom } = await place();
        expect(top >= barBottom && bottom <= windowBottom, "the row's button, below the navbar and inside the window").toBe(true);
      }
      await expect(barSearchBox(page), 'still open, with focus in its box').toBeFocused();

      // Each element focus lands on from here on: the row's button and the Search button by name.
      await trigger.evaluate(el => {
        const w = window as unknown as { landed: string[] };
        w.landed = [];
        document.addEventListener('focusin', e => {
          const t = e.target as Element;
          w.landed.push(t === el ? "the row's button" : t.matches('button[aria-label="Search (Ctrl+K)"]') ? 'the Search button' : t.tagName.toLowerCase());
        }, true);
      });
      await page.keyboard.press('Escape');
      await expect(barSearchBox(page)).toHaveCount(0);
      const takes = where === 'left on screen' ? trigger : searchButton(page);
      await expect(takes, `focus on ${takesFocus}`).toBeFocused();
      await settle(page);
      await expect(takes, `still on ${takesFocus}`).toBeFocused();
      expect(await page.evaluate(() => (window as unknown as { landed: string[] }).landed), `one focus, on ${takesFocus}`).toEqual([takesFocus]);
    });
  }
});

// Back, Forward and a typed fragment close an open row menu, as they close the navbar's panels, and
// focus in it goes back to its button: the menu used to stay open over the page Back landed on.
test.describe('a row menu and history', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const expectClosedOn = async (page: Page, target: Account) => {
    await expect(actionsMenu(page, target)).toHaveCount(0);
    await expect(actionsButton(page, target)).toHaveAttribute('aria-expanded', 'false');
    await expect(actionsButton(page, target)).toBeFocused();
  };
  const openByKeys = async (page: Page, target: Account) => {
    await actionsButton(page, target).focus();
    await page.keyboard.press('Enter');
    await expect(menuItem(page, target, ADMIN_COPY.makeModerator)).toBeFocused();
  };

  test('a typed fragment, Back and Forward each close an open row menu, and focus in it goes back to its button', async ({ page }) => {
    const target = await register(page, 'menuhist');
    await registerAdmin(page);
    await gotoAdmin(page);
    await page.mouse.move(5, 700);

    await openByKeys(page, target);
    await page.evaluate(() => { location.hash = 'typed'; });
    await expectClosedOn(page, target);

    await openByKeys(page, target);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    await expectClosedOn(page, target);

    await openByKeys(page, target);
    await page.goForward();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#typed');
    await expectClosedOn(page, target);
  });

  test("the mouse's Back button closes it too, and Forward with nowhere to go leaves it open with focus in it", async ({ page }) => {
    const target = await register(page, 'menumouse');
    await registerAdmin(page);
    await gotoAdmin(page);
    await page.evaluate(() => { location.hash = 'typed'; });
    await page.mouse.move(5, 700);

    // Opened by a click, on its first item.
    await actionsButton(page, target).click();
    await expect(menuItem(page, target, ADMIN_COPY.makeModerator)).toBeFocused();
    await pressHistoryButton(page, 'forward', 200, 700);
    await page.waitForTimeout(300);
    await expect(actionsMenu(page, target), 'nowhere to go forward').toBeVisible();
    await expect(menuItem(page, target, ADMIN_COPY.makeModerator)).toBeFocused();

    await pressHistoryButton(page, 'back', 200, 700);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    await expectClosedOn(page, target);
  });

  test.describe('in a short window', () => {
    test.use({ viewport: { width: 1280, height: 400 } });

    // The second entry shows the target's row; Back lands on the first, at the top, where it is
    // below the window.
    test('a button Back leaves out of sight gives focus up, so Space scrolls the page and the next Tab starts where the reader is', async ({ page }) => {
      const target = await register(page, 'menuaway');
      await registerAdmin(page);
      await gotoAdmin(page);
      await page.mouse.move(5, 300);
      await page.evaluate(() => { location.hash = 'second'; });
      await rowOf(page, target).evaluate(el => el.scrollIntoView({ block: 'end' }));
      await openByKeys(page, target);

      await page.goBack();
      await landsAt(page, 0);
      await expect(actionsMenu(page, target)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement === document.body), 'focus on the page').toBe(true);
      await page.keyboard.press('Space');
      await expect.poll(() => scrolledAndStill(page), 'Space scrolled the page').toBe(true);
      await expect(actionsMenu(page, target), 'Space opened nothing').toHaveCount(0);

      await page.evaluate(() => window.scrollTo(0, 0));
      await landsAt(page, 0);
      await tabStartsHere(page, actionsButton(page, target));
    });
  });
});

// Back, Forward and a typed fragment close a row's dialog (ConfirmModal), and its "…" button used to
// take focus back wherever Back left it: out of sight, the reader's next Space opened its menu.
test.describe('focus after a dialog that Back closes', () => {
  // Short enough for the page to scroll a row's button away.
  test.use({ viewport: { width: 1280, height: 400 } });

  const deactivateDialog = (page: Page) => page.getByRole('alertdialog', { name: ADMIN_COPY.deactivateTitle, exact: true });
  const deleteDialog = (page: Page) => page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
  const navBottom = (page: Page) => page.evaluate(() => document.querySelector('nav')!.getBoundingClientRect().bottom);
  const focusOnPage = (page: Page) => page.evaluate(() => document.activeElement === document.body);

  // Older accounts first: the target's row comes second, under the admin's, with rows below it.
  async function setUp(page: Page, name: string): Promise<Account> {
    for (let i = 0; i < 5; i++) await register(page, `${name}pad${i}`);
    const target = await register(page, name);
    await registerAdmin(page);
    await gotoAdmin(page);
    await page.mouse.move(5, 300);
    return target;
  }
  // A second entry of the page, made by a typed fragment, with the target's row in view there.
  async function secondEntryAt(page: Page, target: Account) {
    await page.waitForTimeout(400);
    await page.evaluate(() => { location.hash = 'second'; });
    await rowOf(page, target).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
  }
  async function openDeactivate(page: Page, target: Account) {
    await actionsButton(page, target).focus();
    await page.keyboard.press('Enter');
    await expect(menuItem(page, target, ADMIN_COPY.makeModerator)).toBeFocused();
    await menuItem(page, target, ADMIN_COPY.deactivate).click();
    await expect(deactivateDialog(page)).toBeVisible();
  }

  test("a dialog Back closes leaves focus on the page when the row's button ends out of sight, so Space scrolls and the next Tab starts where the reader is", async ({ page }) => {
    const target = await setUp(page, 'dlgaway');
    await secondEntryAt(page, target);
    await openDeactivate(page, target);

    await page.goBack();
    await expect(deactivateDialog(page)).toHaveCount(0);
    await landsAt(page, 0);
    await expect.poll(() => focusOnPage(page), 'focus on the page').toBe(true);
    await page.keyboard.press('Space');
    await expect.poll(() => scrolledAndStill(page), 'Space scrolled the page').toBe(true);
    await expect(actionsMenu(page, target), 'Space opened nothing').toHaveCount(0);

    await page.evaluate(() => window.scrollTo(0, 0));
    await landsAt(page, 0);
    await tabStartsHere(page, actionsButton(page, target));
  });

  test('a button Back leaves partly behind the navbar comes out from under it and takes focus', async ({ page }) => {
    const target = await setUp(page, 'dlgunder');
    // The first entry with the button's middle at the navbar's bottom edge.
    const bar = await navBottom(page);
    const y = await actionsButton(page, target).evaluate((el, bar) => {
      const r = el.getBoundingClientRect();
      return Math.round(window.scrollY + r.top + r.height / 2 - bar);
    }, bar);
    await page.evaluate(y => window.scrollTo(0, y), y);
    await landsAt(page, y);
    await secondEntryAt(page, target);
    await openDeactivate(page, target);

    await page.goBack();
    await expect(deactivateDialog(page)).toHaveCount(0);
    await expect(actionsButton(page, target)).toBeFocused();
    const top = await actionsButton(page, target).evaluate(el => el.getBoundingClientRect().top);
    expect(top, 'the button below the navbar').toBeGreaterThanOrEqual(bar);
  });

  test('a delete that lands after Back closed its dialog gives the Users heading focus only while it shows', async ({ page }) => {
    const target = await setUp(page, 'dlgdel');
    // The first entry at the foot of the list, with the heading out of sight.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const foot = await page.evaluate(() => window.scrollY);
    await secondEntryAt(page, target);
    await actionsButton(page, target).click();
    await menuItem(page, target, ADMIN_COPY.delete).click();
    await deleteDialog(page).getByLabel(ADMIN_COPY.deleteConfirmLabel(target.username), { exact: true }).fill(target.username);
    const held = await holdRoute(page, `**/api/admin/users/${target.id}`);
    await deleteDialog(page).getByRole('button', { name: ADMIN_COPY.delete, exact: true }).click();
    await held.seen;

    await page.goBack();
    await expect(deleteDialog(page)).toHaveCount(0);
    await landsAt(page, foot);
    held.release();
    await expect(toast(page, ADMIN_COPY.deleted(target.username))).toBeVisible();
    await expect(rowOf(page, target)).toHaveCount(0);
    await page.waitForTimeout(200);
    await expect(usersHeading(page), 'the heading, out of sight, never takes focus').not.toBeFocused();
    expect(await focusOnPage(page), 'focus on the page').toBe(true);
  });
});

test.describe('the ring after a dialog closes', () => {
  // Browsers count a screen reader's press as a mouse's, so the row's button used to come back
  // with no ring. Each dialog is opened by real clicks, after which the browser shows none itself.
  const deactivateDialog = (page: Page) => page.getByRole('alertdialog', { name: ADMIN_COPY.deactivateTitle, exact: true });
  const deleteDialog = (page: Page) => page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
  async function open(page: Page, target: Account, item: string) {
    await actionsButton(page, target).click();
    await menuItem(page, target, item).click();
  }

  for (const [engine, activate] of Object.entries(ACTIVATIONS)) {
    test(`a screen reader's press on Cancel, Close or Deactivate, as ${engine} sends it, gives focus back to the row's button with the ring`, async ({ page }) => {
      const target = await register(page, `ring${engine.slice(0, 2).toLowerCase()}`);
      await registerAdmin(page);
      await gotoAdmin(page);
      const trigger = actionsButton(page, target);
      for (const [item, dialog] of [[ADMIN_COPY.deactivate, deactivateDialog], [ADMIN_COPY.delete, deleteDialog]] as const) {
        for (const name of ['Cancel', 'Close']) {
          await open(page, target, item);
          await expect(dialog(page)).toBeVisible();
          await dialog(page).getByRole('button', { name, exact: true }).evaluate(activate);
          await expect(dialog(page), `${item}: ${name}`).toHaveCount(0);
          await expect(trigger, `${item}: ${name}`).toBeFocused();
          expect(await ringOn(trigger), `the ring shows after ${item}'s ${name}`).toBe(true);
        }
      }

      await open(page, target, ADMIN_COPY.deactivate);
      await deactivateDialog(page).getByRole('button', { name: ADMIN_COPY.deactivate, exact: true }).evaluate(activate);
      await expect(deactivateDialog(page)).toHaveCount(0);
      await expect(cellsOf(page, target).nth(1)).toHaveText(ADMIN_COPY.statusDeactivated);
      await expect(trigger).toBeFocused();
      expect(await ringOn(trigger), 'the ring shows once the deactivation lands').toBe(true);
    });
  }

  test("real clicks on Cancel, Close and Deactivate give focus back to the row's button with no ring", async ({ page }) => {
    const target = await register(page, 'ringclick');
    await registerAdmin(page);
    await gotoAdmin(page);
    const trigger = actionsButton(page, target);
    for (const name of ['Cancel', 'Close']) {
      await open(page, target, ADMIN_COPY.deactivate);
      await deactivateDialog(page).getByRole('button', { name, exact: true }).click();
      await expect(deactivateDialog(page), name).toHaveCount(0);
      await expect(trigger, name).toBeFocused();
      expect(await ringOn(trigger), `no ring after ${name}`).toBe(false);
    }
    await open(page, target, ADMIN_COPY.deactivate);
    await deactivateDialog(page).getByRole('button', { name: ADMIN_COPY.deactivate, exact: true }).click();
    await expect(deactivateDialog(page)).toHaveCount(0);
    await expect(cellsOf(page, target).nth(1)).toHaveText(ADMIN_COPY.statusDeactivated);
    await expect(trigger).toBeFocused();
    expect(await ringOn(trigger), 'no ring after Deactivate').toBe(false);
  });
});

test.describe('a change that lands after Back', () => {
  type Change = { item: string; path: string; result: (name: string) => string; dialog?: boolean };
  // In order, each starting from the state the one before left.
  const CHANGES: Change[] = [
    { item: ADMIN_COPY.makeModerator, path: 'role', result: ADMIN_COPY.nowModerator },
    { item: ADMIN_COPY.removeModerator, path: 'role', result: ADMIN_COPY.noLongerModerator },
    { item: ADMIN_COPY.deactivate, path: 'active', result: ADMIN_COPY.isDeactivated, dialog: true },
    { item: ADMIN_COPY.reactivate, path: 'active', result: ADMIN_COPY.activeAgain },
  ];
  const deactivateDialog = (page: Page) => page.getByRole('alertdialog', { name: ADMIN_COPY.deactivateTitle, exact: true });
  async function start(page: Page, target: Account, change: Change) {
    await actionsButton(page, target).click();
    await menuItem(page, target, change.item).click();
    if (change.dialog) await deactivateDialog(page).getByRole('button', { name: ADMIN_COPY.deactivate, exact: true }).click();
  }
  async function goBackHome(page: Page) {
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/');
    await expect(usersTable(page), 'the admin page has gone').toHaveCount(0);
  }
  // The row as the API answers it.
  const row = (target: Account, role: string, active: boolean) => ({
    id: target.id, username: target.username, avatar_url: null, email_masked: '***',
    role, is_active: active, created_at: new Date().toISOString(),
  });

  test('a role change, a deactivation or a reactivation still out when Back leaves the page says so in one toast once it lands', async ({ page }) => {
    const target = await register(page, 'outback');
    await registerAdmin(page);
    for (const change of CHANGES) {
      // From the home page through the account menu, so Back stays in the app.
      await page.goto('/');
      await openAdminFromMenu(page);
      const held = await holdRoute(page, `**/api/admin/users/${target.id}/${change.path}`);
      await start(page, target, change);
      await held.seen;
      await goBackHome(page);
      held.release();
      await expect(toast(page, change.result(target.username)), change.item).toBeVisible();
      await page.waitForTimeout(300);
      await expect(toast(page, change.result(target.username)), `${change.item}: once`).toHaveCount(1);
      await page.unroute(`**/api/admin/users/${target.id}/${change.path}`);
    }
    expect((await userRow(target.username))!.isActive).toBe(true);
  });

  // Answered with its render still to come, or inside Back's own task (helpers/settle.ts).
  for (const [when, answer] of [['just before', answerHoldingRenders], ['inside', answerOnBack]] as const) {
    test(`a role change or a deactivation answered ${when} Back leaves the page says so in one toast`, async ({ page }) => {
      const target = await register(page, `in${when.slice(0, 4)}`);
      await registerAdmin(page);
      await settleInBack(page);
      for (const [change, answered] of [[CHANGES[0], row(target, 'moderator', true)], [CHANGES[2], row(target, 'user', false)]] as const) {
        await page.goto('/');
        await openAdminFromMenu(page);
        await holdNext(page, 'PUT', `/api/admin/users/${target.id}/${change.path}`);
        await start(page, target, change);
        await expect.poll(() => isHeld(page)).toBe(true);
        await answer(page, 200, answered);
        // Frames go on while the render waits: Back comes three of them after the answer.
        if (answer === answerHoldingRenders) {
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
        }
        await goBackHome(page);
        await expect(toast(page, change.result(target.username)), change.item).toBeVisible();
        await page.waitForTimeout(300);
        await expect(toast(page, change.result(target.username)), `${change.item}: once`).toHaveCount(1);
      }
    });
  }

  test('on a second entry of the page, a change that lands after Back is read out there, with no toast', async ({ page }) => {
    const target = await register(page, 'stayback');
    await registerAdmin(page);
    await gotoAdmin(page);
    await page.evaluate(() => { location.hash = 'second'; });
    for (const change of CHANGES) {
      // Back to the first entry, then Forward to the second, in turn.
      const back = page.url().endsWith('#second');
      const route = `**/api/admin/users/${target.id}/${change.path}`;
      const held = await holdRoute(page, route);
      await start(page, target, change);
      await held.seen;
      await (back ? page.goBack() : page.goForward());
      await expect.poll(() => page.evaluate(() => location.hash)).toBe(back ? '' : '#second');
      held.release();
      await expect(announcement(page), change.item).toHaveText(change.result(target.username));
      await page.unroute(route);
      await page.waitForTimeout(300);
      await expect(page.getByRole('status').getByText(change.result(target.username)), `${change.item}: no toast`).toHaveCount(0);
    }
  });
});

test.describe('pages', () => {
  const pager = (page: Page) => page.getByRole('navigation', { name: ADMIN_COPY.pages, exact: true });
  const pagerLink = (page: Page, name: string) => pager(page).getByRole('link', { name, exact: true });
  const listedPage = (page: Page, n: number) => page.waitForResponse(r => {
    const url = new URL(r.url());
    // The first page is asked for with no query.
    return url.pathname === '/api/admin/users' && r.request().method() === 'GET' && (url.searchParams.get('page') ?? '1') === String(n);
  });
  const address = (page: Page) => page.evaluate(() => location.pathname + location.search);
  let inserted: number[] = [];

  test.afterEach(async () => {
    await deleteAccounts(inserted);
    inserted = [];
  });

  // An admin and, behind it, a page and three more of accounts written by SQL an hour ago, so
  // the admin comes first. The page size, the total and the first page's rows.
  async function setUp(page: Page): Promise<{ admin: Account; pageSize: number; total: number; first: ListedRow[] }> {
    const admin = await registerAdmin(page);
    const { pageSize } = await gotoAdmin(page);
    inserted = await insertAccounts('pg', pageSize + 3);
    const { total, rows } = await gotoAdmin(page);
    expect(total, 'two pages at least').toBeGreaterThan(pageSize);
    return { admin, pageSize, total, first: rows };
  }

  // Newest first: every row no newer than the one before, the next page's included. Other tests
  // add and remove accounts meanwhile, so a row may show on both sides of a page's edge.
  const newestFirst = (rows: ListedRow[]) => rows.every((r, i) => i === 0 || Date.parse(r.created_at) <= Date.parse(rows[i - 1].created_at));

  test('Previous and Next go a page at a time, each opening at its top with the Users heading focused, and only a page there is to go to is a link', async ({ page }) => {
    const { admin, pageSize, total, first } = await setUp(page);
    const pages = Math.ceil(total / pageSize);
    await expect(pager(page)).toMatchAriaSnapshot([
      `- navigation "${ADMIN_COPY.pages}":`,
      '  - /children: equal',
      `  - text: ${ADMIN_COPY.pageOf('1', pages.toLocaleString('en-US'))}`,
      `  - link "${ADMIN_COPY.next}"`,
    ].join('\n'));
    expect((await tableIds(page))[0], 'the admin first').toBe(admin.id);
    expect(await tableIds(page)).toHaveLength(pageSize);
    // Previous on the first page is greyed text that nothing reads out or tabs to.
    const previousOff = pager(page).locator('[aria-hidden="true"]', { hasText: ADMIN_COPY.previous });
    await expect(previousOff).toBeVisible();
    expect(await previousOff.evaluate(el => el.matches('a, button, [tabindex]'))).toBe(false);

    // Next by the keyboard.
    await pagerLink(page, ADMIN_COPY.next).focus();
    let answer = listedPage(page, 2);
    await page.keyboard.press('Enter');
    const second = (await (await answer).json()) as ListedPage;
    expect(second.page).toBe(2);
    await expect.poll(() => address(page)).toBe('/admin?page=2');
    await expect(usersHeading(page)).toBeFocused();
    expect(await page.evaluate(() => window.scrollY), 'at the top').toBe(0);
    expect(await tableIds(page)).toEqual(second.users.map(r => r.id));
    expect(newestFirst([...first, ...second.users]), 'newest first across the two pages').toBe(true);
    await expect(pager(page).getByText(ADMIN_COPY.pageOf('2', pages.toLocaleString('en-US')), { exact: true })).toBeVisible();
    if (pages === 2) {
      await expect(pager(page).getByRole('link')).toHaveCount(1);
      const nextOff = pager(page).locator('[aria-hidden="true"]', { hasText: ADMIN_COPY.next });
      await expect(nextOff).toBeVisible();
      expect(await nextOff.evaluate(el => el.matches('a, button, [tabindex]'))).toBe(false);
    }

    // Previous by a click, from the foot of the page.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    answer = listedPage(page, 1);
    await pagerLink(page, ADMIN_COPY.previous).click();
    await answer;
    await expect.poll(() => address(page)).toBe('/admin');
    await expect(usersHeading(page)).toBeFocused();
    expect(await page.evaluate(() => window.scrollY), 'at the top').toBe(0);
    expect((await tableIds(page))[0]).toBe(admin.id);
  });

  test('Back and Forward between pages land where the reader left each, and a reload keeps the page', async ({ page }) => {
    const { pageSize } = await setUp(page);
    // Past the quiet after a load, in which no scroll counts.
    await pastTheQuiet(page);
    await leaveAt(page, 1500);
    // The DOM's click, which scrolls nothing into view first.
    let answer = listedPage(page, 2);
    await pagerLink(page, ADMIN_COPY.next).evaluate(el => (el as HTMLElement).click());
    const second = ((await (await answer).json()) as ListedPage).users.map(r => r.id);
    await expect.poll(() => address(page)).toBe('/admin?page=2');
    await landsAt(page, 0);
    await expect.poll(() => tableIds(page), 'the second page shows').toEqual(second);
    await leaveAt(page, 300);

    answer = listedPage(page, 1);
    await page.goBack();
    await answer;
    await expect.poll(() => address(page)).toBe('/admin');
    await expect.poll(async () => (await tableIds(page)).length).toBe(pageSize);
    await landsAt(page, 1500);
    answer = listedPage(page, 2);
    await page.goForward();
    await answer;
    await expect.poll(() => address(page)).toBe('/admin?page=2');
    await expect.poll(() => tableIds(page)).toEqual(second);
    await landsAt(page, 300);

    answer = listedPage(page, 2);
    await page.reload();
    await answer;
    await expect.poll(() => tableIds(page)).toEqual(second);
    await expect.poll(() => address(page)).toBe('/admin?page=2');
    await landsAt(page, 300);
  });

  test('an address past the last page, or one that names no page, is put right in place, with no entry added', async ({ page }) => {
    const { pageSize, total } = await setUp(page);
    const last = Math.ceil(total / pageSize);
    for (const [path, corrected] of [
      ['/admin?page=999', `/admin?page=${last}`],
      ['/admin?page=99999999999999', `/admin?page=${last}`],
      ['/admin?page=abc', '/admin'],
      ['/admin?page=1', '/admin'],
      ['/admin?page=02', '/admin'],
      ['/admin?page=0', '/admin'],
      ['/admin?page=2&utm_source=x', '/admin?page=2'],
    ] as const) {
      await page.goto(path);
      const entries = await page.evaluate(() => history.length);
      await expect.poll(() => address(page), path).toBe(corrected);
      await expect(pager(page).getByText(ADMIN_COPY.pageOf(corrected === '/admin' ? '1' : corrected.split('=')[1], last.toLocaleString('en-US')), { exact: true }), path).toBeVisible();
      expect(await page.evaluate(() => history.length), `${path}: replaced`).toBe(entries);
    }
  });

  test('a search runs across pages, starts on its own first page, and clearing it goes back to the first page of every account', async ({ page }) => {
    const { pageSize } = await setUp(page);
    await page.goto('/admin?page=2');
    await expect(pager(page)).toBeVisible();
    const before = await page.evaluate(() => history.length);
    const q = `${fx.token}_pg`;
    const searched = page.waitForResponse(r => new URL(r.url()).pathname === '/api/admin/users/search');
    await searchBox(page).fill(q);
    const res = await searched;
    expect(res.request().postDataJSON()).toEqual({ q, page: 1 });
    await expect.poll(() => address(page)).toBe('/admin');
    expect(await page.evaluate(() => history.length), 'no entry added').toBe(before);
    const n = inserted.length;
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(n, n.toLocaleString('en-US')));
    expect(await tableIds(page)).toEqual(inserted.slice().reverse().slice(0, pageSize));

    const next = page.waitForResponse(r => new URL(r.url()).pathname === '/api/admin/users/search');
    await pagerLink(page, ADMIN_COPY.next).click();
    expect((await next).request().postDataJSON()).toEqual({ q, page: 2 });
    await expect.poll(() => address(page)).toBe('/admin?page=2');
    await expect.poll(() => tableIds(page)).toEqual(inserted.slice(0, n - pageSize).reverse());
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(n, n.toLocaleString('en-US')));

    const listed = listedPage(page, 1);
    await page.getByRole('button', { name: ADMIN_COPY.clearSearch, exact: true }).click();
    const all = (await (await listed).json()) as ListedPage;
    await expect.poll(() => address(page)).toBe('/admin');
    const pages = Math.ceil(all.total / all.page_size).toLocaleString('en-US');
    await expect(pager(page).getByText(ADMIN_COPY.pageOf('1', pages), { exact: true })).toBeVisible();
  });

  test("a delete takes the next page's first account into its page", async ({ page }) => {
    const { pageSize, total } = await setUp(page);
    // The newest account written, on the first page behind the admin.
    const target = { id: inserted[inserted.length - 1], username: `e2e_${fx.token}_pg${inserted.length}` };
    expect(await tableIds(page), 'on the first page').toContain(target.id);
    await page.locator(`[data-admin-actions="${target.id}"]`).click();
    await actionsMenu(page, target as Account).getByRole('menuitem', { name: ADMIN_COPY.delete, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: ADMIN_COPY.deleteTitle, exact: true });
    await dialog.getByLabel(ADMIN_COPY.deleteConfirmLabel(target.username), { exact: true }).fill(target.username);
    const refill = listedPage(page, 1);
    await dialog.getByRole('button', { name: ADMIN_COPY.delete, exact: true }).click();
    const refilled = (await (await refill).json()) as ListedPage;
    expect(refilled.total).toBe(total - 1);
    await expect.poll(() => tableIds(page)).toEqual(refilled.users.map(r => r.id));
    expect(await tableIds(page)).toHaveLength(pageSize);
    expect(await tableIds(page)).not.toContain(target.id);
    await expect(statusLine(page)).toHaveText(ADMIN_COPY.accounts(total - 1, (total - 1).toLocaleString('en-US')));
  });

  test('at 320px the pager fits, with nothing to scroll sideways', async ({ page }) => {
    await setUp(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/admin?page=2');
    await expect(pagerLink(page, ADMIN_COPY.previous)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    const [prev, middle, next] = await pager(page).locator(':scope > *').evaluateAll(els => els.map(el => el.getBoundingClientRect().top));
    expect([middle, next].map(t => Math.abs(t - prev) < 8), 'one row').toEqual([true, true]);
  });

  test.describe('pages kept while the page is open', () => {
    test('Back shows the page seen at once, at the place left, while it is asked for again', async ({ page }) => {
      await setUp(page);
      await pastTheQuiet(page);
      await leaveAt(page, 1500);
      const first = await tableIds(page);
      let answer = listedPage(page, 2);
      await pagerLink(page, ADMIN_COPY.next).evaluate(el => (el as HTMLElement).click());
      const second = ((await (await answer).json()) as ListedPage).users.map(r => r.id);
      await expect.poll(() => address(page)).toBe('/admin?page=2');
      await expect.poll(() => tableIds(page), 'the second page shows').toEqual(second);
      await leaveAt(page, 300);

      const held = await holdRoute(page, '**/api/admin/users');
      answer = listedPage(page, 1);
      await page.goBack();
      await held.seen;
      expect(await tableIds(page), 'the first page, before its answer').toEqual(first);
      await landsAt(page, 1500);
      held.release();
      await answer;
      await page.unroute('**/api/admin/users');

      await page.goForward();
      await expect.poll(() => address(page)).toBe('/admin?page=2');
      expect(await tableIds(page)).toEqual(second);
      await landsAt(page, 300);
    });

    test('leaving the page forgets its pages: Back asks for the list before showing it, then lands at the place left', async ({ page }) => {
      await setUp(page);
      await pastTheQuiet(page);
      await leaveAt(page, 1500);
      await page.getByRole('link', { name: 'Stellar Blade Guide' }).click();
      // Gone, or Back could cancel the home page's render and leave it mounted.
      await expect(usersHeading(page)).toHaveCount(0);

      const held = await holdRoute(page, '**/api/admin/users');
      const answer = listedPage(page, 1);
      await page.goBack();
      await held.seen;
      await expect(usersHeading(page)).toBeVisible();
      await expect(usersTable(page), 'no list kept to show').toHaveCount(0);
      held.release();
      await answer;
      await page.unroute('**/api/admin/users');
      await expect(usersTable(page)).toBeVisible();
      await landsAt(page, 1500);
    });
  });

  test.describe('a search kept in its history entry', () => {
    // The answer to a search for `q` on page `n`.
    const searchedPage = (page: Page, q: string, n: number) => page.waitForResponse(r => {
      if (new URL(r.url()).pathname !== '/api/admin/users/search') return false;
      const body = r.request().postDataJSON() as { q: string; page?: number };
      return body.q === q && (body.page ?? 1) === n;
    });
    async function searchFor(page: Page, q: string) {
      const answer = searchedPage(page, q, 1);
      await searchBox(page).fill(q);
      return (await (await answer).json()) as ListedPage;
    }
    const keptSearch = (page: Page) =>
      page.evaluate(() => (history.state as { usr?: { sbAdmin?: unknown } } | null)?.usr?.sbAdmin ?? null);
    // Every request's address, to show that none holds the search.
    const addressesOf = (page: Page) => {
      const seen: string[] = [];
      page.on('request', r => seen.push(r.url()));
      page.on('framenavigated', f => seen.push(f.url()));
      return seen;
    };

    test('typing a search adds no history entry, writes the entry once it settles, and never puts it in an address', async ({ page }) => {
      const calls = await recordHistoryCalls(page);
      await setUp(page);
      const seen = addressesOf(page);
      const entries = await page.evaluate(() => history.length);
      const before = (await calls()).length;
      const q = `${fx.token}_pg`;
      const answer = searchedPage(page, q, 1);
      // A letter every 30 ms, in the page's own time, well inside the 300 ms the search waits.
      await searchBox(page).evaluate(async (el, q) => {
        const input = el as HTMLInputElement;
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        input.focus();
        for (let i = 1; i <= q.length; i++) {
          setValue.call(input, q.slice(0, i));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(r => setTimeout(r, 30));
        }
      }, q);
      await answer;
      await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(inserted.length, inserted.length.toLocaleString('en-US')));
      await expect.poll(() => keptSearch(page)).toEqual({ v: 1, path: '/admin', q });
      const made = (await calls()).slice(before);
      expect(made.map(c => c.method), 'one write, in place').toEqual(['replaceState']);
      expect(made[0].url, 'the address left as it was').toBeNull();
      expect(await page.evaluate(() => history.length), 'no entry added').toBe(entries);
      expect(await address(page)).toBe('/admin');
      expect(seen.filter(u => u.includes(q)), 'no address holds the search').toEqual([]);
    });

    test("Back and Forward bring back each entry's search, in the box and the list", async ({ page }) => {
      await setUp(page);
      const seen = addressesOf(page);
      const a = `${fx.token}_pg`;
      const b = `${fx.token}_pg1`;
      const bFinds = inserted.filter((_, i) => String(i + 1).startsWith('1')).length;
      await searchFor(page, a);
      // Page 2 of the search, in an entry of its own that keeps it.
      let answer = searchedPage(page, a, 2);
      await pagerLink(page, ADMIN_COPY.next).click();
      await answer;
      await expect.poll(() => address(page)).toBe('/admin?page=2');
      expect(await keptSearch(page)).toEqual({ v: 1, path: '/admin', q: a });
      // Another search there starts on its own first page, the address following in place.
      const entries = await page.evaluate(() => history.length);
      await searchFor(page, b);
      await expect.poll(() => address(page)).toBe('/admin');
      await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(bFinds, bFinds.toLocaleString('en-US')));
      expect(await keptSearch(page)).toEqual({ v: 1, path: '/admin', q: b });
      expect(await page.evaluate(() => history.length)).toBe(entries);

      answer = searchedPage(page, a, 1);
      await page.goBack();
      await answer;
      await expect(searchBox(page)).toHaveValue(a);
      await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(inserted.length, inserted.length.toLocaleString('en-US')));
      expect(await address(page)).toBe('/admin');

      answer = searchedPage(page, b, 1);
      await page.goForward();
      await answer;
      await expect(searchBox(page)).toHaveValue(b);
      await expect(statusLine(page)).toHaveText(ADMIN_COPY.accountsMatch(bFinds, bFinds.toLocaleString('en-US')));
      expect(seen.filter(u => u.includes(a)), 'no address holds a search').toEqual([]);
    });

    test('leaving the page and coming Back, or a reload, brings back the search and its page', async ({ page }) => {
      await setUp(page);
      const seen = addressesOf(page);
      const a = `${fx.token}_pg`;
      await searchFor(page, a);
      let answer = searchedPage(page, a, 2);
      await pagerLink(page, ADMIN_COPY.next).click();
      await answer;
      await expect.poll(() => address(page)).toBe('/admin?page=2');

      await page.getByRole('link', { name: 'Stellar Blade Guide' }).click();
      await expect.poll(() => address(page)).toBe('/');
      // Gone, or Back could cancel the home page's render and leave it mounted.
      await expect(usersHeading(page)).toHaveCount(0);
      answer = searchedPage(page, a, 2);
      await page.goBack();
      await answer;
      await expect(searchBox(page)).toHaveValue(a);
      await expect(pager(page).getByText(ADMIN_COPY.pageOf('2', '2'), { exact: true })).toBeVisible();

      answer = searchedPage(page, a, 2);
      await page.reload();
      await answer;
      await expect(searchBox(page)).toHaveValue(a);
      await expect(pager(page).getByText(ADMIN_COPY.pageOf('2', '2'), { exact: true })).toBeVisible();
      expect(await address(page)).toBe('/admin?page=2');
      expect(seen.filter(u => u.includes(a)), 'no address holds the search').toEqual([]);
    });

    test('a cleared search leaves the entry keeping none, and a new visit opens with none', async ({ page }) => {
      await setUp(page);
      const a = `${fx.token}_pg`;
      await searchFor(page, a);
      await expect.poll(() => keptSearch(page)).toEqual({ v: 1, path: '/admin', q: a });
      const listed = listedPage(page, 1);
      await page.getByRole('button', { name: ADMIN_COPY.clearSearch, exact: true }).click();
      await listed;
      await expect.poll(() => keptSearch(page)).toBeNull();

      await searchFor(page, a);
      await page.getByRole('link', { name: 'Stellar Blade Guide' }).click();
      await expect(usersHeading(page)).toHaveCount(0);
      const again = listedPage(page, 1);
      await openAdminFromMenu(page);
      await again;
      await expect(searchBox(page)).toHaveValue('');
      expect(await keptSearch(page)).toBeNull();
    });
  });
});

test.describe('on a phone 320px wide', () => {
  test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });

  test('the search box shows its whole placeholder at the 16px phones get, and keeps its full label for screen readers', async ({ page }) => {
    await registerAdmin(page);
    await gotoAdmin(page);
    // Found by its label, which screen readers read: the full words, kept.
    const box = searchBox(page);
    await expect(box).toHaveAttribute('placeholder', ADMIN_COPY.searchPlaceholder);
    const fit = await box.evaluate(el => {
      const input = el as HTMLInputElement;
      const s = getComputedStyle(input);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      return {
        fontSize: s.fontSize,
        text: ctx.measureText(input.placeholder).width,
        room: input.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight),
      };
    });
    expect(fit.fontSize, 'a coarse pointer gets 16px').toBe('16px');
    expect(fit.text, `${fit.text}px of placeholder in ${fit.room}px`).toBeLessThanOrEqual(fit.room);
  });
});
