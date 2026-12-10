import { test, expect, type Page } from '@playwright/test';
import { chromeTree, type AXNode } from '../helpers/accessibility';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { holdRoute } from '../helpers/route';
import { CRASH_MESSAGE, CRASH_TITLE } from '../../client/src/constants/errorCopy';

// The landmarks a screen reader lists, from Chrome's own tree: the navbar's navigation, then the
// page's main, then the footer, a content info landmark holding the Footer navigation. The page's
// own landmarks and headings sit inside main, where a detail page's Contents sidebar is one
// landmark, its navigation named Contents.

const LANDMARKS = ['banner', 'complementary', 'contentinfo', 'form', 'main', 'navigation', 'region', 'search'];
const PAGES = [
  '/', '/levels/eidos-7', '/collectibles/cans', '/walkthroughs/side-quests',
  '/walkthroughs/side-quests/urgent-information', '/privacy', '/no-such-page',
];

type Landmark = { role: string; name: string; within: string[] };

const landmarks = (tree: AXNode[]): Landmark[] => tree
  .filter((node) => LANDMARKS.includes(node.role))
  .map((node) => ({ role: node.role, name: node.name, within: node.path.filter((role) => LANDMARKS.includes(role)) }));

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('footer')).toBeVisible();
}

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test("the navbar and the footer sit outside the page's main, and the footer is a content info landmark", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const url of PAGES) {
      await open(page, url);
      const tree = await chromeTree(page);
      const marks = landmarks(tree);
      const where = `${url} at ${width}`;
      const navbar = { role: 'navigation', name: '', within: [] };
      const footer = { role: 'contentinfo', name: '', within: [] };
      const footerNav = { role: 'navigation', name: 'Footer', within: ['contentinfo'] };
      expect(marks[0], `${where}: the navbar comes first`).toEqual(navbar);
      expect(marks.filter((m) => m.role === 'main'), where).toEqual([{ role: 'main', name: '', within: [] }]);
      expect(marks.filter((m) => m.role === 'contentinfo'), where).toEqual([footer]);
      expect(marks.filter((m) => m.name === 'Footer'), where).toEqual([footerNav]);
      // Everything else is the page's own, inside main.
      const outside = marks.slice(1).filter((m) => m.role !== 'main' && !m.within.includes('main'));
      expect(outside, where).toEqual([footer, footerNav]);
      expect(tree.filter((n) => n.role === 'heading' && !n.path.includes('main')).map((n) => n.name), where).toEqual([]);
    }
  }
});

test('the root error page, above the layout, has a main of its own', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  // Search results with no list make the navbar's search throw, outside the page's error boundary.
  await page.route('**/api/search/**', (route) => route.fulfill({ json: { query: 'e2e', total: 1, results: null } }));
  await page.goto('/levels');
  await page.getByRole('button', { name: 'Search (Ctrl+K)' }).click();
  await page.getByPlaceholder('Search…').fill('e2e');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(CRASH_TITLE);
  await expect(page.getByText(CRASH_MESSAGE)).toBeVisible();
  const tree = await chromeTree(page);
  expect(landmarks(tree)).toEqual([{ role: 'main', name: '', within: [] }]);
  expect(tree.filter((n) => n.role === 'heading' && !n.path.includes('main')).map((n) => n.name)).toEqual([]);
});

test("a detail page's Contents sidebar is one landmark, the navigation named Contents, loading or loaded", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const contents = [{ role: 'navigation', name: 'Contents', within: ['main'] }];
  const sidebar = async () => landmarks(await chromeTree(page))
    .filter((m) => m.role === 'complementary' || m.name === 'Contents');
  for (const [url, api] of [
    ['/levels/eidos-7', '**/api/levels/eidos-7'],
    ['/collectibles/cans', '**/api/collectibles/cans'],
    ['/walkthroughs/side-quests/urgent-information', '**/api/walkthroughs/side-quests/urgent-information'],
  ]) {
    const held = await holdRoute(page, api);
    await page.goto(url);
    await held.seen;
    await expect(page.getByRole('heading', { name: 'Contents', exact: true })).toBeVisible();
    expect(await sidebar(), `${url}, loading`).toEqual(contents);
    held.release();
    await expect(page.locator('aside nav a').first()).toBeVisible();
    expect(await sidebar(), `${url}, loaded`).toEqual(contents);
  }
});

