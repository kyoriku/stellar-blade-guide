import { test, expect } from '@playwright/test';
import { chromeNames } from '../helpers/accessibility';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// A heading reads what it shows, with the gap the eye sees: a card's quantity after its title
// ("Drone Upgrade Module x2"), and the comment count after "Comments" ("Comments (5)"). The names
// here are Chrome's own, from its accessibility tree.

type Item = { id: number; title: string; quantity: number; level: string; types: string[] };

const levelSlug = (name: string) => name.toLowerCase().replace(/\s+/g, '-');

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

test("a card's quantity is read after a space, on its level page and in a type page's A–Z list", async ({ page }) => {
  const items = (await (await page.request.get('/api/collectibles/')).json()) as Item[];
  const counted = items.filter((item) => item.quantity > 1);
  expect(counted.length, 'some cards show a quantity').toBeGreaterThan(0);
  for (const level of [...new Set(counted.map((item) => item.level))]) {
    await page.goto(`/levels/${levelSlug(level)}`);
    const here = counted.filter((item) => item.level === level);
    await expect(page.locator(`#collectible-${here[0].id}`)).toBeVisible();
    for (const item of here) {
      expect(await chromeNames(page, `#collectible-${item.id} h3`), `${item.title} [${item.id}]`)
        .toEqual([`${item.title} x${item.quantity}`]);
    }
    // A card with no quantity reads its title alone.
    const single = items.find((item) => item.level === level && item.quantity === 1)!;
    expect(await chromeNames(page, `#collectible-${single.id} h3`)).toEqual([single.title]);
  }

  // In A–Z the cards are h2s, read the same way.
  const modules = counted.filter((item) => item.types.includes('Drone Upgrade Module'));
  await page.goto('/upgrades/drone-upgrade-modules');
  await page.getByRole('button', { name: 'A–Z', exact: true }).filter({ visible: true }).first().click();
  await expect(page.locator('[data-location-heading]')).toHaveCount(0);
  const names = await chromeNames(page, 'article[id] h2');
  expect(names.filter((name) => / x\d+$/.test(name)).sort())
    .toEqual(modules.map((item) => `${item.title} x${item.quantity}`).sort());
  expect(names.filter((name) => /\Sx\d+$/.test(name))).toEqual([]);
});

test('the Comments heading reads its count after a space', async ({ page }) => {
  const url = '/walkthroughs/side-quests/urgent-information';
  const { id } = (await (await page.request.get(`/api${url}`)).json()) as { id: number };
  const created = new Date().toISOString();
  const comment = (n: number, parent: number | null = null) => ({
    id: 990000 + n, content_type: 'walkthrough', content_id: id, parent_id: parent, body: `E2E comment ${n}`,
    is_deleted: false, created_at: created, updated_at: created,
    user: { id: 1, username: 'e2e_someone', avatar_url: null, role: 'user' }, replies: [] as unknown[],
  });
  let thread: unknown[] = [];
  await page.route(`**/api/comments/walkthrough/${id}`, (route) => route.fulfill({ json: thread }));
  const heading = '[data-comments-heading]';

  await page.goto(url);
  await expect(page.getByText('No comments yet')).toBeVisible();
  expect(await chromeNames(page, heading)).toEqual(['Comments']);

  thread = [comment(1)];
  await page.reload();
  await expect(page.locator('#comment-990001')).toBeVisible();
  expect(await chromeNames(page, heading)).toEqual(['Comments (1)']);

  // Replies count too: three comments and two replies.
  thread = [{ ...comment(1), replies: [comment(2, 990001), comment(3, 990001)] }, comment(4), comment(5)];
  await page.reload();
  await expect(page.locator('#comment-990005')).toBeVisible();
  expect(await chromeNames(page, heading)).toEqual(['Comments (5)']);
});

