import { test, expect } from '@playwright/test';
import { readFixtures, type Fixtures } from '../helpers/db';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';
import { expectCurrentBuild } from '../helpers/build';
import { API_ORIGIN } from '../helpers/guard';

// Raw-HTML proofs for the server-injected head tags: these fetch uvicorn
// directly (serving the built dist with heads spliced at the <!--seo-->
// marker), never Vite, whose dev shell has no injection. A build older than
// the client's sources fails them first; the server re-reads the shell per
// request in DEBUG, so a fresh build needs no restart.

let fx: Fixtures;

test.describe('server-injected head tags', () => {
  test.beforeAll(() => {
    expectCurrentBuild();
    fx = readFixtures();
  });

  test.beforeEach(async ({ context }) => {
    await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
  });

  test('raw HTML carries the level head', async ({ request }) => {
    const res = await request.get(`${API_ORIGIN}/levels/great-desert`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body).toMatch(/<title data-seo="server">All \d+ Great Desert Collectibles \| Stellar Blade Guide<\/title>/);
    expect(body).toContain('href="https://stellarbladeguide.com/levels/great-desert"');
    expect(body).toMatch(/property="og:image" content="https:\/\/img\.stellarbladeguide\.com\/[^"]+-w1200\.webp"/);
  });

  test('raw HTML matches the hydrated DOM', async ({ page, request }) => {
    // Cross-language parity guard: the Python renderer and SEO.tsx must agree.
    const body = await (await request.get(`${API_ORIGIN}/collectibles/passcodes`)).text();
    const rawTitle = body.match(/<title data-seo="server">([^<]+)<\/title>/)?.[1];
    const rawDescription = body.match(/name="description" content="([^"]+)"/)?.[1];
    expect(rawTitle).toBeTruthy();
    expect(rawDescription).toBeTruthy();
    await page.goto('/collectibles/passcodes');
    await expect(page).toHaveTitle(rawTitle!);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', rawDescription!);
  });

  test('noindex routes carry robots meta in raw HTML', async ({ request }) => {
    const body = await (await request.get(`${API_ORIGIN}/login`)).text();
    expect(body).toContain('content="noindex, nofollow"');
  });

  test('unknown paths get the 404-mirror head', async ({ request }) => {
    const body = await (await request.get(`${API_ORIGIN}/definitely-not-a-page`)).text();
    expect(body).toContain('<title data-seo="server">404 Page Not Found | Stellar Blade Guide</title>');
    expect(body).toContain('content="noindex, nofollow"');
    expect(body).not.toContain('rel="canonical"');
  });

  test('a page path with capitals is one no-store 301 to its lowercase spelling', async ({ request }) => {
    for (const [path, location] of [
      ['/UPGRADES/Weapon-Cores', '/upgrades/weapon-cores'],
      // Capitals and another spelling of the type, in one hop.
      ['/WALKTHROUGHS/SIDE-QUEST/Reboot?ref=QR', '/walkthroughs/side-quests/reboot?ref=QR'],
    ]) {
      const res = await request.get(`${API_ORIGIN}${path}`, { maxRedirects: 0 });
      expect(res.status(), path).toBe(301);
      expect(res.headers()['location'], path).toBe(location);
      expect(res.headers()['cache-control'], path).toBe('no-store');
    }
  });

  test('a path that is not printable text gets a 404 before any route', async ({ request }) => {
    // The path guard runs with DEBUG on too. A page path gets the 404 page, never a second
    // spelling of a page or FastAPI's JSON.
    for (const path of ['/lev%0Aels', '/levels/eidos-7%0A', '/levels/eidos-7%E2%80%A8']) {
      const res = await request.get(`${API_ORIGIN}${path}`, { maxRedirects: 0 });
      expect(res.status(), path).toBe(404);
      expect(res.headers()['cache-control'], path).toBe('no-store');
      expect(await res.text(), path).toContain('<title data-seo="server">404 Page Not Found | Stellar Blade Guide</title>');
    }
    for (const path of ['/api/health%0A', '/api/collectibles/%0A']) {
      const res = await request.get(`${API_ORIGIN}${path}`);
      expect(res.status(), path).toBe(404);
      expect(await res.json(), path).toEqual({ detail: 'Not Found' });
    }
  });

  test('etag revalidation returns 304', async ({ request }) => {
    const first = await request.get(`${API_ORIGIN}/levels/nest`);
    const etag = first.headers()['etag'];
    expect(etag).toBeTruthy();
    const second = await request.get(`${API_ORIGIN}/levels/nest`, {
      headers: { 'If-None-Match': etag },
    });
    expect(second.status()).toBe(304);
  });

  test('a seeded walkthrough gets a DB-derived head', async ({ request }) => {
    // The fixture's e2e-fixture mission type passes the type gate via the
    // DEBUG bypass; the title comes from the DB row, proving new walkthroughs
    // need no code or JSON change.
    const body = await (await request.get(
      `${API_ORIGIN}/walkthroughs/e2e-fixture/${fx.walkthroughSlug}`,
    )).text();
    expect(body).toContain(
      `<title data-seo="server">${fx.walkthroughTitle} Walkthrough | Stellar Blade Guide</title>`,
    );
  });

  test('hydration dedupes the server head', async ({ page }) => {
    await page.goto(`${API_ORIGIN}/levels/great-desert`);
    await expect(page.getByText(/^\d+ collectibles$/)).toBeVisible();
    expect(await page.locator('title').count()).toBe(1);
    expect(await page.locator('head [data-seo="server"]').count()).toBe(0);
    await expect(page).toHaveTitle(/^All \d+ Great Desert Collectibles \| Stellar Blade Guide$/);
  });
});
