import { test, expect, type Page } from '@playwright/test';
import { readFixtures, createCommentThread, deleteFixtureComments, type Fixtures } from '../helpers/db';
import { nextTestIp, TEST_IP_HEADER, makeUser, apiRegister, apiDeleteUser, type TestUser } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { holdCloseEvent } from '../helpers/dialog';
import { answerOnBack, dialogFramesWith, holdNext, isHeld, settleInBack } from '../helpers/settle';
import { expectBusyNow, expectBusyPattern, idleBox } from '../helpers/busy';
import { entryKeyHere, savedY, settle, tabStartsHere } from '../helpers/scroll';
import { SERVER_ERROR_MESSAGE } from '../../client/src/constants/errorCopy';
import { ACTIVATIONS, ringOn } from '../helpers/activation';

// The comment delete dialog (components/ConfirmModal.tsx), on the bulk dialog's
// pattern: a labelled modal that takes focus and gives it back, and refuses every
// way out while the delete is out. Back, Forward and a typed fragment close it.

let fx: Fixtures;

const MESSAGE = 'This comment will be removed. This action cannot be undone.';
// Short enough that the comment is out of view at the top of the fixture walkthrough.
const SHORT_WINDOW = { width: 1280, height: 320 };
// The first entry's offset, with the comment out of view. Not 0, where ScrollToTop puts a page
// whose hash went: only the browser's restore lands here.
const ENTRY_OFFSET = 40;

test.describe('comment delete dialog', () => {
  let ip: string;
  let user: TestUser;
  let parentId: number;
  let replyId: number;
  let pagePath: string;
  // A walkthrough section near the top of the page.
  let sectionId: string;

  test.beforeAll(() => {
    fx = readFixtures();
  });

  test.beforeEach(async ({ page, context }) => {
    ip = nextTestIp();
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip });
    user = makeUser(fx.token, 'cdel');
    await apiRegister(page, user, ip);
    ({ parentId, replyId } = await createCommentThread(fx, user.username));
    pagePath = `/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`;
    sectionId = fx.titledSection.anchor;
    await page.addInitScript(() => localStorage.setItem('sb_has_session', '1'));
    await page.goto(pagePath);
  });

  test.afterEach(async ({ page }) => {
    await deleteFixtureComments(fx);
    await apiDeleteUser(page, user, ip);
  });

  // The parent's own block is its first child; the reply, by the same user, comes after.
  const own = (page: Page) => page.locator(`#comment-${parentId}`).locator(':scope > div').first();
  const deleteAction = (page: Page) => own(page).getByRole('button', { name: 'Delete', exact: true });
  const deletedBody = (page: Page) => own(page).locator('p', { hasText: '[deleted]' });
  const dialog = (page: Page) => page.getByRole('alertdialog', { name: 'Delete comment' });
  const heading = (page: Page) => page.getByRole('heading', { name: /^Comments/ });
  // Toasts sit in the page's one role="status" region.
  const toast = (page: Page, text: string) => page.getByRole('status').getByText(text, { exact: true });
  // What a delete that lands out of the reader's sight says.
  const DELETED = 'The comment was deleted.';
  // The API's own refusal, worded as the server words it.
  const REFUSED = 'Cannot delete this comment';

  test('opens as a labelled modal with focus on Cancel, and gives focus back on Escape', async ({ page }) => {
    await deleteAction(page).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toHaveAccessibleDescription(MESSAGE);
    await expect(dialog(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(dialog(page).getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    // closedby="none" would also stop Android's back gesture closing it.
    await expect(dialog(page)).not.toHaveAttribute('closedby', 'none');

    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(deleteAction(page)).toBeFocused();

    // Every other way out works too while nothing is running, so the refusals below
    // are refusals and not dead controls.
    for (const exit of ['close', 'cancel', 'backdrop'] as const) {
      await deleteAction(page).click();
      await expect(dialog(page)).toBeVisible();
      if (exit === 'close') await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
      if (exit === 'cancel') await dialog(page).getByRole('button', { name: 'Cancel' }).click();
      if (exit === 'backdrop') await page.mouse.click(5, 5);
      await expect(dialog(page), exit).toHaveCount(0);
      await expect(deleteAction(page), exit).toBeFocused();
    }
  });

  // Browsers count a screen reader's press as a mouse's, so the Delete button used to come back
  // with no ring. The dialog is opened by a real click, after which the browser shows none itself.
  for (const [engine, activate] of Object.entries(ACTIVATIONS)) {
    test(`a screen reader's press on Cancel or Close, as ${engine} sends it, gives focus back to Delete with the ring`, async ({ page }) => {
      for (const name of ['Cancel', 'Close']) {
        await deleteAction(page).click();
        await expect(dialog(page)).toBeVisible();
        await dialog(page).getByRole('button', { name, exact: true }).evaluate(activate);
        await expect(dialog(page), name).toHaveCount(0);
        await expect(deleteAction(page), name).toBeFocused();
        expect(await ringOn(deleteAction(page)), `the ring shows after ${name}`).toBe(true);
      }
    });
  }

  test('a real click on Cancel gives focus back to Delete with no ring', async ({ page }) => {
    await deleteAction(page).click();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(deleteAction(page)).toBeFocused();
    expect(await ringOn(deleteAction(page)), 'no ring').toBe(false);
  });

  // Pressed by its lower part with its top behind the navbar, Delete takes focus back from under
  // the bar: the browser's own scroll to a focused control ignores a fixed bar.
  test('Delete partly behind the navbar comes out from under it as it takes focus back', async ({ page }) => {
    await page.addStyleTag({ content: 'body { padding-bottom: 100vh }' });
    const navBottom = () => page.evaluate(() => document.querySelector('nav')!.getBoundingClientRect().bottom);
    for (const exit of ['Cancel', 'Escape'] as const) {
      const nav = await navBottom();
      const { top, height } = await deleteAction(page).evaluate((el, nav) => {
        window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - (nav - 8));
        const { top, height } = el.getBoundingClientRect();
        return { top, height };
      }, nav);
      expect(top, `${exit}: Delete's top behind the navbar`).toBeLessThan(nav);
      await deleteAction(page).click({ position: { x: 8, y: height - 3 } });
      await expect(dialog(page)).toBeVisible();
      if (exit === 'Cancel') await dialog(page).getByRole('button', { name: 'Cancel' }).click();
      else await page.keyboard.press('Escape');
      await expect(dialog(page), exit).toHaveCount(0);
      await expect(deleteAction(page), exit).toBeFocused();
      const after = await deleteAction(page).evaluate(el => el.getBoundingClientRect().top);
      expect(after, `${exit}: Delete below the navbar`).toBeGreaterThanOrEqual(await navBottom());
    }
  });

  test('refuses every way out while the delete is out, and a forced close lets it finish', async ({ page }) => {
    const del = await holdRoute(page, `**/api/comments/${parentId}`);
    const actionIdle = await idleBox(deleteAction(page));
    await deleteAction(page).click();
    // The dialog's Delete: a spinner in its label's place, at its idle size.
    const confirm = dialog(page).getByRole('button', { name: 'Delete', exact: true });
    await expectBusyPattern(confirm, {
      name: 'Delete', busyText: 'Deleting…', live: dialog(page).locator('[aria-live="polite"]'),
      press: () => confirm.click(), seen: del.seen,
    });
    await expect(dialog(page)).not.toHaveAttribute('closedby', 'none');

    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeVisible();
    // aria-disabled buttons still take presses (the handler refuses them), but
    // Playwright waits for them to enable, so these clicks are forced.
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).click({ force: true });
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click({ force: true });
    await expect(dialog(page)).toBeVisible();
    await page.mouse.click(5, 5); // the backdrop
    await expect(dialog(page)).toBeVisible();

    // Chrome's close watcher can still force a close on a repeated Escape or back
    // gesture; headless Chromium never does, so the test closes it the same way.
    await dialog(page).evaluate(d => (d as HTMLDialogElement).close());
    await expect(dialog(page)).toHaveCount(0);
    // The comment's own Delete shows it now, the same way. The dialog's announcement
    // went with it; the comment's own region says it.
    await expectBusyNow(deleteAction(page), actionIdle, {
      name: 'Delete', busyText: 'Deleting…', live: own(page).locator('[aria-live="polite"]'),
    });

    del.release();
    await expect(deletedBody(page)).toBeVisible();
    await expect(heading(page)).toBeFocused();
  });

  test('leaves focus alone when the delete lands after someone moved on', async ({ page }) => {
    const del = await holdRoute(page, `**/api/comments/${parentId}`);
    await deleteAction(page).click();
    await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await del.seen;
    await dialog(page).evaluate(d => (d as HTMLDialogElement).close());
    await expect(dialog(page)).toHaveCount(0);
    // While it runs, they start writing a comment; the delete must not pull them away.
    const box = page.getByPlaceholder('Share your thoughts, tips, or questions…');
    await box.click();
    await expect(box).toBeFocused();
    del.release();
    await expect(deletedBody(page)).toBeVisible();
    await expect(box).toBeFocused();
  });

  test('sends focus to the Comments heading once the delete has taken its button, without scrolling there', async ({ page }) => {
    // A short window with the comment at its top puts the heading above it.
    await page.setViewportSize({ width: 1280, height: 320 });
    await own(page).evaluate(el => el.scrollIntoView({ block: 'start' }));
    expect(await heading(page).evaluate(el => el.getBoundingClientRect().bottom), 'heading off-screen').toBeLessThan(0);
    const scrolled = await page.evaluate(() => window.scrollY);

    await deleteAction(page).click();
    await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(deletedBody(page)).toBeVisible();
    await expect(heading(page)).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    // Counted once, not polled: the toast would land with the dialog's close, before the heading took
    // focus, and a polled count would pass once the toast had timed out.
    expect(await toast(page, DELETED).count(), 'no toast: the comment changed in front of the reader').toBe(0);
  });

  test('waits for the list to update before focusing the heading, when the dialog closes first', async ({ page }) => {
    // TanStack re-renders the list on a setTimeout(0), in no fixed order with the
    // dialog's close (Safari's timers floor at 1 ms, so there the close usually wins).
    // A paused clock holds that timer, which forces the close to land first.
    await expect(deleteAction(page)).toBeVisible();
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000);
    await deleteAction(page).click();
    await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    // Let the close's effects run (React posts them as messages; two turns is ample),
    // then check focus has not gone back to a Delete button about to disappear.
    await page.evaluate(() => new Promise(resolve => {
      const ch = new MessageChannel();
      let turns = 0;
      ch.port1.onmessage = () => (++turns === 2 ? resolve(null) : ch.port2.postMessage(null));
      ch.port2.postMessage(null);
    }));
    await expect(deleteAction(page)).not.toBeFocused();
    await expect(deletedBody(page)).toHaveCount(0); // the list has not updated yet
    await expect(heading(page)).not.toBeFocused(); // and the heading waits for it

    await page.clock.runFor(100);
    await expect(deletedBody(page)).toBeVisible();
    await expect(heading(page)).toBeFocused();
  });

  // Under a modal only Back, Forward and a typed fragment can navigate, and Back or Forward between
  // two entries of one page keeps the comment, and so its dialog, mounted.
  test.describe('across entries of one page', () => {
    test.use({ viewport: SHORT_WINDOW });

    const offset = (page: Page) => page.evaluate(() => window.scrollY);
    const scrollLock = (page: Page) => page.evaluate(() => document.body.style.overflow);
    // Nothing has focus, so a Delete button out of view can't take the reader's next Space.
    const focusOnPage = (page: Page) => page.evaluate(() => document.activeElement === document.body);

    // A second entry of the page, by a typed fragment, as the bell's link to a comment on the
    // page already open makes one. The first entry waits at ENTRY_OFFSET.
    async function secondEntry(page: Page): Promise<void> {
      await page.evaluate(y => window.scrollTo(0, y), ENTRY_OFFSET);
      await expect.poll(() => offset(page)).toBe(ENTRY_OFFSET);
      await expect(deleteAction(page), 'the comment is out of view on the first entry').not.toBeInViewport();
      await page.goto(`${pagePath}#comment-${parentId}`);
      await expect(deleteAction(page)).toBeInViewport();
    }

    // Chromium's click focuses Delete, so the dialog's close gives focus back to it. Safari's click
    // never focuses a button, so its close gives focus to nothing, and only the comment's own
    // focus() can put it on Delete.
    const clickAsSafari = (page: Page) => page.evaluate(() => {
      const showModal = HTMLDialogElement.prototype.showModal;
      HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
        (document.activeElement as HTMLElement | null)?.blur();
        showModal.call(this);
      };
    });

    // The lock goes in the same task as the dialog's onClosed, so focus has settled once it has.
    async function closed(page: Page): Promise<void> {
      await expect(dialog(page)).toHaveCount(0);
      await expect.poll(() => scrollLock(page), 'the scroll lock let go').not.toBe('hidden');
    }

    // The navbar's bottom edge: what sits wholly above it, though inside the window, is out of sight.
    const navBottom = (page: Page) => page.evaluate(() => document.querySelector('nav')!.getBoundingClientRect().bottom);

    // Scrolls the first entry so Delete's `edge` sits `at` px from the window's top, and says where.
    async function leaveDeleteAt(page: Page, edge: 'top' | 'bottom', at: number) {
      const y = await deleteAction(page).evaluate((el, { edge, at }) =>
        Math.round(window.scrollY + el.getBoundingClientRect()[edge] - at), { edge, at });
      await page.evaluate(y => window.scrollTo(0, y), y);
      await expect.poll(() => offset(page)).toBe(y);
      const { top, bottom } = await deleteAction(page).evaluate(el => el.getBoundingClientRect().toJSON() as DOMRect);
      return { y, top, bottom };
    }

    // Scrolls the first entry so the walkthrough's section near the top shows its heading 20 px below
    // the navbar, well above the comment, and says where.
    async function leaveSectionShowing(page: Page) {
      const nav = await navBottom(page);
      const y = await page.locator(`[id="${sectionId}"]`).getByRole('heading').first().evaluate((el, at) =>
        Math.round(window.scrollY + el.getBoundingClientRect().top - at), nav + 20);
      expect(y, 'below the page\'s top, where only the browser\'s restore lands').toBeGreaterThan(0);
      await page.evaluate(y => window.scrollTo(0, y), y);
      await expect.poll(() => offset(page)).toBe(y);
      await expect(deleteAction(page), 'the comment is out of view there').not.toBeInViewport();
      return y;
    }

    // The second entry, where the comment shows, with its dialog open.
    async function openOnSecondEntry(page: Page): Promise<void> {
      await page.goto(`${pagePath}#comment-${parentId}`);
      await expect(deleteAction(page)).toBeInViewport();
      await deleteAction(page).click();
      await expect(dialog(page)).toBeVisible();
    }

    for (const browser of ['Chromium', 'Safari'] as const) {
      test(`Back to the page's other entry closes it, with focus on the page and the offset Back restored (click as in ${browser})`, async ({ page }) => {
        if (browser === 'Safari') await clickAsSafari(page);
        await secondEntry(page);
        await deleteAction(page).click();
        await expect(dialog(page)).toBeVisible();

        await page.goBack();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
        await closed(page);
        expect(await focusOnPage(page), 'focus on the page, not on Delete out of view').toBe(true);
        expect(await offset(page), 'the offset Back restored').toBe(ENTRY_OFFSET);
      });

      test(`Back to an entry that leaves Delete behind the navbar closes it, with focus on the page (click as in ${browser})`, async ({ page }) => {
        if (browser === 'Safari') await clickAsSafari(page);
        const nav = await navBottom(page);
        const { y, top, bottom } = await leaveDeleteAt(page, 'bottom', nav - 15);
        expect(bottom, 'Delete ends behind the navbar').toBeLessThanOrEqual(nav);
        expect(top, 'inside the window, where its top edge alone would count it on screen').toBeGreaterThanOrEqual(0);
        await openOnSecondEntry(page);

        await page.goBack();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
        await closed(page);
        expect(await offset(page), 'the offset Back restored').toBe(y);
        expect(await focusOnPage(page), 'focus on the page, not on Delete behind the navbar').toBe(true);
        // So Space pages the window, rather than pressing a Delete they can't see.
        await page.keyboard.press('Space');
        await expect.poll(() => offset(page)).toBeGreaterThan(y);
        await expect(dialog(page)).toHaveCount(0);
      });

      // Chrome lands a page load's first Back to an entry with a hash on its anchor, where the dialog's
      // close gives focus back to a Delete that shows there; the scroll memory then puts the page
      // right, a frame later, to a place that hides it.
      test(`the first Back to a comment's address, put right to a place that hides Delete, leaves focus on the page (click as in ${browser})`, async ({ page }) => {
        // A document loaded on the parent's address, so the Back to that entry is its first.
        await page.goto('about:blank');
        await page.goto(`${pagePath}#comment-${parentId}`);
        await expect(deleteAction(page)).toBeInViewport();
        if (browser === 'Safari') await clickAsSafari(page);
        await settle(page);
        const nav = await navBottom(page);
        const { y, bottom } = await leaveDeleteAt(page, 'bottom', nav - 15);
        expect(bottom, 'Delete ends behind the navbar').toBeLessThanOrEqual(nav);
        const key = await entryKeyHere(page);
        await expect.poll(() => savedY(page, key), 'that place is saved').toBe(y);
        // The reply's address, with the parent's Delete brought into view there.
        await page.goto(`${pagePath}#comment-${replyId}`);
        await deleteAction(page).evaluate(el => el.scrollIntoView({ block: 'center' }));
        await expect(deleteAction(page)).toBeInViewport();
        await deleteAction(page).click();
        await expect(dialog(page)).toBeVisible();

        await page.goBack();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#comment-${parentId}`);
        await closed(page);
        await expect.poll(() => offset(page), 'put right to the place saved').toBe(y);
        await expect.poll(() => focusOnPage(page), 'focus on the page, not on Delete behind the navbar').toBe(true);
        // So Space pages the window, rather than pressing a Delete they can't see.
        await page.keyboard.press('Space');
        await expect.poll(() => offset(page)).toBeGreaterThan(y);
        await expect(dialog(page)).toHaveCount(0);
      });

      // Delete gives up focus, and the next Tab starts where Back landed, not at the page's top.
      test(`after Back to an entry well above the comment, the next Tab starts where Back landed (click as in ${browser})`, async ({ page }) => {
        if (browser === 'Safari') await clickAsSafari(page);
        const y = await leaveSectionShowing(page);
        await openOnSecondEntry(page);

        await page.goBack();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
        await closed(page);
        expect(await offset(page), 'the offset Back restored').toBe(y);
        expect(await focusOnPage(page), 'focus on the page').toBe(true);
        await tabStartsHere(page, own(page));
      });

      // The scroll memory's move takes focus off Delete, and the next Tab starts where it put the page.
      test(`after the first Back to a comment's address, put right to a place well above it, the next Tab starts there (click as in ${browser})`, async ({ page }) => {
        await page.goto('about:blank');
        await page.goto(`${pagePath}#comment-${parentId}`);
        await expect(deleteAction(page)).toBeInViewport();
        if (browser === 'Safari') await clickAsSafari(page);
        await settle(page);
        const y = await leaveSectionShowing(page);
        const key = await entryKeyHere(page);
        await expect.poll(() => savedY(page, key), 'that place is saved').toBe(y);
        await page.goto(`${pagePath}#comment-${replyId}`);
        await deleteAction(page).evaluate(el => el.scrollIntoView({ block: 'center' }));
        await expect(deleteAction(page)).toBeInViewport();
        await deleteAction(page).click();
        await expect(dialog(page)).toBeVisible();

        await page.goBack();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#comment-${parentId}`);
        await closed(page);
        await expect.poll(() => offset(page), 'put right to the place saved').toBe(y);
        await expect.poll(() => focusOnPage(page), 'focus on the page').toBe(true);
        await tabStartsHere(page, own(page));
      });

      test(`Forward to the entry where the comment shows closes it, and gives focus back to Delete (click as in ${browser})`, async ({ page }) => {
        if (browser === 'Safari') await clickAsSafari(page);
        await secondEntry(page);
        await page.goBack();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
        await deleteAction(page).click();
        await expect(dialog(page)).toBeVisible();

        await page.goForward();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#comment-${parentId}`);
        await closed(page);
        await expect(deleteAction(page)).toBeInViewport();
        await expect(deleteAction(page)).toBeFocused();
      });
    }

    // The navbar is 4rem and a border, so its height follows the reader's default font size, which
    // the root's font size stands in for here. At 16px it is 65px.
    test('with a larger default font, Back to an entry that leaves Delete behind the taller navbar leaves focus on the page', async ({ page }) => {
      await page.addStyleTag({ content: 'html { font-size: 20px }' });
      const nav = await navBottom(page);
      expect(nav, 'the navbar grows with the font').toBeGreaterThan(65);
      const { y, bottom } = await leaveDeleteAt(page, 'bottom', nav - 10);
      expect(bottom, 'Delete ends behind the navbar').toBeLessThanOrEqual(nav);
      expect(bottom, 'below where the navbar ends at 16px').toBeGreaterThan(65);
      await openOnSecondEntry(page);

      await page.goBack();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
      await closed(page);
      expect(await offset(page), 'the offset Back restored').toBe(y);
      expect(await focusOnPage(page), 'focus on the page, not on Delete behind the navbar').toBe(true);
    });

    test('with a smaller default font, Back to an entry that leaves Delete just below the shorter navbar gives focus back to it', async ({ page }) => {
      await page.addStyleTag({ content: 'html { font-size: 12px }' });
      const nav = await navBottom(page);
      expect(nav, 'the navbar shrinks with the font').toBeLessThan(65);
      const { y, top, bottom } = await leaveDeleteAt(page, 'top', nav + 2);
      expect(top, 'Delete shows below the navbar').toBeGreaterThan(nav);
      expect(bottom, 'all of it above where the navbar ends at 16px').toBeLessThanOrEqual(65);
      await openOnSecondEntry(page);

      await page.goBack();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
      await closed(page);
      expect(await offset(page), 'the offset Back restored').toBe(y);
      await expect(deleteAction(page)).toBeFocused();
    });

    test('a fragment typed with it open closes it, and leaves focus on the page at the fragment', async ({ page }) => {
      await deleteAction(page).scrollIntoViewIfNeeded();
      await deleteAction(page).click();
      await expect(dialog(page)).toBeVisible();

      await page.goto(`${pagePath}#${sectionId}`);
      await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#${sectionId}`);
      await closed(page);
      expect(await focusOnPage(page), 'focus on the page, not on Delete out of view').toBe(true);
      await expect(page.locator(`[id="${sectionId}"]`)).toBeInViewport();
      await expect(deleteAction(page)).not.toBeInViewport();
    });

    test('Back while the delete is out closes it, and the delete lands without moving the page', async ({ page }) => {
      const del = await holdRoute(page, `**/api/comments/${parentId}`);
      await secondEntry(page);
      const actionIdle = await idleBox(deleteAction(page));
      await deleteAction(page).click();
      await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
      await del.seen;

      await page.goBack();
      await closed(page);
      // The comment's own Delete shows it now, as after a forced close.
      await expectBusyNow(deleteAction(page), actionIdle, {
        name: 'Delete', busyText: 'Deleting…', live: own(page).locator('[aria-live="polite"]'),
      });
      expect(await focusOnPage(page), 'focus on the page, not on Delete out of view').toBe(true);
      expect(await offset(page), 'the offset Back restored').toBe(ENTRY_OFFSET);

      del.release();
      await expect(deletedBody(page)).toBeVisible();
      await expect(toast(page, DELETED), 'it landed out of sight, so a toast says so').toBeVisible();
      expect(await offset(page), 'the delete landed where the reader was').toBe(ENTRY_OFFSET);
      // The Comments heading is out of sight below: focus stays on the page, and Tab starts here.
      expect(await focusOnPage(page), 'focus on the page, not on Comments out of sight').toBe(true);
      await tabStartsHere(page, heading(page));
    });

    test('a refusal that lands after Back leaves focus on the page with Comments out of sight', async ({ page }) => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let arrived!: () => void;
      const seen = new Promise<void>(resolve => { arrived = resolve; });
      await page.route(`**/api/comments/${parentId}`, async route => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        arrived();
        await gate;
        await route.fulfill({ status: 403, json: { detail: REFUSED } });
      });
      await secondEntry(page);
      await deleteAction(page).click();
      await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
      await seen;

      await page.goBack();
      await closed(page);
      expect(await offset(page), 'the offset Back restored').toBe(ENTRY_OFFSET);
      release();
      await expect(toast(page, REFUSED)).toBeVisible();
      expect(await offset(page), 'the refusal landed where the reader was').toBe(ENTRY_OFFSET);
      expect(await focusOnPage(page), 'focus on the page, not on Comments out of sight').toBe(true);
      await tabStartsHere(page, heading(page));
    });

    // Deletes with the answer held, holds the close event, and goes Back: the dialog is closed, though
    // the comment hasn't heard yet.
    async function deleteThenBackBeforeTheCloseEvent(page: Page, seen: Promise<void>) {
      await secondEntry(page);
      await deleteAction(page).click();
      await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
      await seen;
      const letGo = await holdCloseEvent(page);
      await page.goBack();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
      expect(await page.locator('dialog').evaluate(d => (d as HTMLDialogElement).open), 'closed by Back').toBe(false);
      expect(await scrollLock(page), 'and still mounted').toBe('hidden');
      return letGo;
    }

    test('a delete that lands before the closed dialog sends its close event says so too', async ({ page }) => {
      const del = await holdRoute(page, `**/api/comments/${parentId}`);
      const letGo = await deleteThenBackBeforeTheCloseEvent(page, del.seen);
      del.release();
      await expect(toast(page, DELETED)).toBeVisible();
      await expect(deletedBody(page)).toBeVisible();
      await letGo();
      await closed(page);
      expect(await offset(page), 'the delete landed where the reader was').toBe(ENTRY_OFFSET);
      expect(await focusOnPage(page), 'focus on the page, not on Comments out of sight').toBe(true);
      await tabStartsHere(page, heading(page));
    });

    test('a failure that lands before the closed dialog sends its close event says so', async ({ page }) => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let arrived!: () => void;
      const seen = new Promise<void>(resolve => { arrived = resolve; });
      await page.route(`**/api/comments/${parentId}`, async route => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        arrived();
        await gate;
        await route.fulfill({ status: 500, json: { detail: 'Internal error' } });
      });
      const letGo = await deleteThenBackBeforeTheCloseEvent(page, seen);
      release();
      await expect(toast(page, SERVER_ERROR_MESSAGE)).toBeVisible();
      await letGo();
      await closed(page);
      await expect(deletedBody(page), 'the comment stays').toHaveCount(0);
      expect(await focusOnPage(page), 'focus on the page, not on Delete out of view').toBe(true);
    });
  });

  // Back to another page unmounts the thread, and the comment with it, before the dialog's own close
  // runs, so a delete still out lands where nothing shows it.
  test.describe('a delete that lands after Back to another page', () => {
    // The thread opened from the bell's link on the home page, so Back stays in the app.
    async function openFromTheBell(page: Page) {
      await page.route('**/api/notifications', route => route.fulfill({ json: {
        items: [{
          id: 1, type: 'comment_reply', actor_username: 'e2e_someone', label: 'the fixture walkthrough',
          url: `${pagePath}#comment-${parentId}`, content_type: 'walkthrough', content_id: fx.walkthroughId,
          is_read: false, created_at: new Date().toISOString(),
        }],
        unread_count: 1,
      } }));
      await page.route('**/api/notifications/*/read', route => route.fulfill({ status: 204 }));
      await page.goto('/');
      await page.getByRole('button', { name: /^Notifications/ }).click();
      await page.getByRole('link', { name: /on the fixture walkthrough/ }).click();
      await expect(deleteAction(page)).toBeInViewport();
    }

    // Deletes with the request held, goes Back to the home page, and then lets the answer through.
    async function deleteThenBack(page: Page, held: { seen: Promise<void>; release: () => void }) {
      await deleteAction(page).click();
      await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
      await held.seen;
      await page.goBack();
      await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/');
      await expect(deleteAction(page), 'the thread has gone with its page').toHaveCount(0);
      held.release();
    }

    test('a toast says it went through once it lands', async ({ page }) => {
      await openFromTheBell(page);
      await deleteThenBack(page, await holdRoute(page, `**/api/comments/${parentId}`));
      await expect(toast(page, DELETED)).toBeVisible();
    });

    test('a toast says a refused delete was refused once it lands', async ({ page }) => {
      await openFromTheBell(page);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let arrived!: () => void;
      const seen = new Promise<void>(resolve => { arrived = resolve; });
      await page.route(`**/api/comments/${parentId}`, async route => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        arrived();
        await gate;
        await route.fulfill({ status: 403, json: { detail: REFUSED } });
      });
      await deleteThenBack(page, { seen, release: () => release() });
      await expect(toast(page, REFUSED)).toBeVisible();
    });

    // An answer that lands inside Back's own task, before the home page renders: the dialog goes
    // with the thread before any frame paints the result.
    async function deleteAnsweredInBack(page: Page, status: number) {
      await settleInBack(page);
      await openFromTheBell(page);
      await deleteAction(page).click();
      await holdNext(page, 'DELETE', `/api/comments/${parentId}`);
      await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
      await expect.poll(() => isHeld(page)).toBe(true);
      await answerOnBack(page, status);
      await page.goBack();
      await expect.poll(() => isHeld(page), 'answered in Back').toBe(false);
      await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/');
    }

    test('a toast says a delete that went through just before Back went through', async ({ page }) => {
      await deleteAnsweredInBack(page, 204);
      await expect(toast(page, DELETED)).toBeVisible();
    });

    test('a toast says a delete that failed just before Back failed, which the dialog never showed', async ({ page }) => {
      await deleteAnsweredInBack(page, 500);
      await expect(toast(page, SERVER_ERROR_MESSAGE)).toBeVisible();
      expect(await dialogFramesWith(page, SERVER_ERROR_MESSAGE), 'no frame painted it in the dialog').toBe(0);
    });
  });
});
