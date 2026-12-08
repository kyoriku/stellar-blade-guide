import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { sectionsShow } from '../helpers/scroll';

// Previous and Next keep the walkthrough page mounted. Followed by a click or Enter, the page they
// open gives its heading focus once it shows: with that page still loading, focus dropped to the
// page with the skeleton, and with it cached, stayed on the same link, which then led further on.

const FIRST = '/walkthroughs/main-story/7th-airborne-squad';
const SECOND_API = '**/api/walkthroughs/main-story/scavenger-adam';

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const footerLink = (page: Page, label: 'Next' | 'Previous') =>
  page.getByRole('link', { name: new RegExp(`^${label} `) });

test.describe('Previous and Next', () => {
  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('Next to a page still loading gives its heading focus once it shows', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    const held = await holdRoute(page, SECOND_API);
    await footerLink(page, 'Next').click();
    await held.seen;
    held.release();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await expect(heading(page)).toBeFocused();
  });

  test('Next to a cached page, by Enter, gives its heading focus, and Tab carries on from there', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    await footerLink(page, 'Next').click();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await page.goBack();
    await expect(heading(page)).toHaveText('7th Airborne Squad');

    await footerLink(page, 'Next').focus();
    await page.keyboard.press('Enter');
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await expect(heading(page)).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => {
      const active = document.activeElement!;
      const next = [...document.querySelectorAll('a')].find(a => a.textContent?.startsWith('Next'))!;
      const following = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return following(document.querySelector('h1')!, active) && following(active, next);
    }), 'Tab goes on from the heading, not from the footer').toBe(true);
  });

  test('Previous to a cached page with nothing before it gives its heading focus', async ({ page }) => {
    await page.goto(FIRST);
    await sectionsShow(page);
    await footerLink(page, 'Next').click();
    await expect(heading(page)).toHaveText('Scavenger Adam');
    await footerLink(page, 'Previous').click();
    await expect(heading(page)).toHaveText('7th Airborne Squad');
    await expect(heading(page)).toBeFocused();
  });
});
