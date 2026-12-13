import { test, expect, type Page } from '@playwright/test';
import { nextTestIp, TEST_IP_HEADER } from '../helpers/auth';

// A gallery tile's backdrop pulses only while its image loads. Once loaded it keeps the opacity
// the pulse had reached as a plain style, with no animation left on it: WebKit composites an
// element whose infinite opacity animation is merely paused (KeyframeEffect's
// isCurrentlyAffectingProperty asks only for the active phase), and the image painted over it
// for overlap, which kept every loaded image's decoded bitmap in a layer of its own and killed
// iPhone tabs on long pages when zoomed. No WebKit runs here, so this pins WebKit's input, the
// animations left on the page, and Chromium's own layer tree. Images are answered with a
// placeholder, and every lazy image is made eager, so whole pages load without scrolling.

// A 1x1 PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const PAGES = [
  '/cosmetics/nano-suits',
  '/levels/xion',
  '/walkthroughs/main-story/eye-of-the-hurricane',
];

// A gallery tile: the one button with this class (button.group alone also finds the phone menu's).
const TILE = 'button.aspect-video';

// No touch, so every tile keeps its file: a touch screen lets far-off ones go (image-release.spec.ts),
// and these tests load every tile at once.
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: false });

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: nextTestIp() });
});

const servePlaceholders = (page: Page) =>
  page.route('https://img.stellarbladeguide.com/**', route =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }));

async function loadEveryTile(page: Page, path: string) {
  await page.goto(path);
  const tiles = page.locator(`${TILE} img`);
  await expect(tiles.first()).toBeAttached();
  // decode() settles once the image has loaded and decoded, and refuses a broken one.
  // (naturalWidth can't tell: a 1x1 placeholder offered as 1200w reads as 0.)
  await page.evaluate(tile => Promise.all([...document.querySelectorAll<HTMLImageElement>(`${tile} img`)]
    .map(img => { img.loading = 'eager'; return img.decode(); })), TILE);
  return tiles.count();
}

// What is left on the page's tiles once the images' own fades have ended.
const tileAnimations = (page: Page) => page.evaluate(async tile => {
  const inTiles = () => document.getAnimations().filter(a => {
    const target = (a.effect as KeyframeEffect | null)?.target;
    return target instanceof Element && target.closest(tile);
  });
  await Promise.all(inTiles().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {})));
  return inTiles().map(a => (a instanceof CSSAnimation ? a.animationName : a.constructor.name));
}, TILE);

for (const path of PAGES) {
  test(`no loaded tile keeps an opacity animation on ${path}`, async ({ page }) => {
    await servePlaceholders(page);
    const count = await loadEveryTile(page, path);
    expect(count).toBeGreaterThan(50);
    // The gallery's own decode and state update land just after the test's decode settles.
    await expect.poll(() => tileAnimations(page)).toEqual([]);
  });
}

test('no gallery image or backdrop gets a layer of its own once loaded', async ({ page }) => {
  await servePlaceholders(page);
  await loadEveryTile(page, PAGES[0]);
  // A running fade is a layer of its own, so this waits for them all to end.
  await tileAnimations(page);
  await page.waitForTimeout(200);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.getDocument', { depth: 0 });
  const tree = new Promise<{ layerId: string; backendNodeId?: number; drawsContent: boolean }[]>(resolve => {
    cdp.on('LayerTree.layerTreeDidChange', e => { if (e.layers) resolve(e.layers); });
  });
  await cdp.send('LayerTree.enable');
  // A scroll sends a fresh tree.
  await page.evaluate(() => window.scrollBy(0, 1));
  const layers = await tree;
  const inTiles: string[] = [];
  for (const layer of layers) {
    if (!layer.backendNodeId) continue;
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: layer.backendNodeId }).catch(() => ({ object: null }));
    if (!object?.objectId) continue;
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `function () { return this instanceof Element && this.closest(${JSON.stringify(TILE)}) ? this.tagName : '' }`,
      returnByValue: true,
    });
    if (result.value) {
      const { compositingReasonIds = [] } = await cdp.send('LayerTree.compositingReasons', { layerId: layer.layerId });
      inTiles.push(`${result.value} (${compositingReasonIds.join(', ')})`);
    }
  }
  expect(inTiles).toEqual([]);
});

test('a backdrop keeps the opacity its pulse had reached when the image loads', async ({ page }) => {
  // Every image but the first answers at once; the first waits for the test.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let heldUrl = '';
  let arrived!: () => void;
  const seen = new Promise<void>(resolve => { arrived = resolve; });
  await page.route('https://img.stellarbladeguide.com/**', async route => {
    if (!heldUrl) {
      heldUrl = route.request().url();
      arrived();
      await held;
    }
    await route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
  });
  await page.goto(PAGES[0]);
  await seen;
  await expect(page.locator(`${TILE} [data-backdrop]`).first()).toBeAttached();
  // The held image's tile: the first that offers the held file (currentSrc is empty until it loads).
  const index = await page.evaluate(({ tile, url }) => [...document.querySelectorAll<HTMLImageElement>(`${tile} img`)]
    .findIndex(img => img.srcset.split(', ').some(candidate => candidate.split(' ')[0] === url)), { tile: TILE, url: heldUrl });
  expect(index).toBeGreaterThanOrEqual(0);
  const heldBackdrop = page.locator(`${TILE} [data-backdrop]`).nth(index);
  const heldImage = page.locator(`${TILE} img`).nth(index);
  // Halfway through the pulse, where it reaches 0.5, and held there until the load reads it.
  await heldBackdrop.evaluate(el => {
    const pulse = el.getAnimations()[0];
    pulse.pause();
    pulse.currentTime = 1000;
  });
  await expect.poll(() => heldBackdrop.evaluate(el => getComputedStyle(el).opacity)).toBe('0.5');
  release();
  await heldImage.evaluate(el => (el as HTMLImageElement).decode());
  // Past the image's fade too, so a later style change would show.
  await page.waitForTimeout(500);
  await expect.poll(() => heldBackdrop.evaluate(el => ({
    opacity: getComputedStyle(el).opacity,
    animations: el.getAnimations().length,
  }))).toEqual({ opacity: '0.5', animations: 0 });
});
