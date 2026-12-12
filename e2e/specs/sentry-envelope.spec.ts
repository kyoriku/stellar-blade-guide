import { test, expect, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CRASH_TITLE } from '../../client/src/constants/errorCopy';
import { expectCurrentBuild } from '../helpers/build';
import { EDGE, type Answer } from '../helpers/edge';
import { NO_RELEASE_WARNING } from '../../client/src/utils/sentryBuild';

// The client built with a fake DSN and served from inside the browser: page.route answers or
// refuses every request, so nothing reaches Sentry, the API or the dev servers. The DSN's host
// can't resolve, and the spec checks that no request named a sentry.io host.

const CLIENT = path.resolve(__dirname, '..', '..', 'client');
// Nothing listens here: page.route answers every request to it.
const ORIGIN = 'http://127.0.0.1:41799';
const INGEST = 'https://o0.ingest.us.invalid';
const DSN = 'https://publickey0@o0.ingest.us.invalid/0';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const LEVEL = '/levels/eidos-7';
// A string rejection has no frames, so it is always reported: sent after a case, its envelope
// arriving alone shows the case sent nothing.
const SENTINEL = 'e2e-sentinel';
// A walkthrough whose Contents observer the browser refuses: its answer is held, so the page builds the
// observer once before it lands and once after.
const REFUSED = '/walkthroughs/main-story/e2e-refused';
const REFUSED_WALKTHROUGH = {
  id: 1, slug: 'e2e-refused', title: 'E2E Refused', subtitle: null, level: null, mission_type: 'main-story',
  objectives: null, display_order: 1, thumbnail_url: null, rewards: null, available_after: null,
  content: [
    { order: 1, section_title: 'First', text: 'One.', is_boss: false, images: [] },
    { order: 2, section_title: 'Second', text: 'Two.', is_boss: false, images: [] },
  ],
};

// Production's policy with the fake ingest host; server/tests/test_csp.py compares this line with
// security_headers.py, so a request the real policy would block fails here too.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://res.cloudinary.com https://img.stellarbladeguide.com https://lh3.googleusercontent.com https://cdn.discordapp.com; connect-src 'self' https://cloudflareinsights.com https://o0.ingest.us.invalid; font-src 'self'; base-uri 'self'; form-action 'self'; frame-src 'none'; frame-ancestors 'none'; object-src 'none';";

interface SentFrame { filename?: string }
interface SentException {
  type?: string;
  value?: string;
  mechanism?: { type?: string; handled?: boolean };
  stacktrace?: { frames?: SentFrame[] };
}
interface SentEvent {
  user?: unknown;
  release?: string;
  environment?: string;
  breadcrumbs?: unknown;
  contexts?: Record<string, unknown>;
  request?: unknown;
  sdk?: { integrations?: string[]; settings?: { infer_ip?: string } };
  exception?: { values?: SentException[] };
}
interface Envelope { body: string; items: { header: { type?: string }; payload: unknown }[] }

// An envelope is newline-separated JSON: its header, then each item's header and payload.
function parseEnvelope(body: string): Envelope {
  const lines = body.split('\n').filter(line => line !== '');
  const items: Envelope['items'] = [];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    items.push({ header: JSON.parse(lines[i]) as { type?: string }, payload: JSON.parse(lines[i + 1]) });
  }
  return { body, items };
}

const eventOf = (envelope: Envelope) => envelope.items[0].payload as SentEvent;
const valuesOf = (envelope: Envelope) => (eventOf(envelope).exception?.values ?? []).map(value => value.value ?? '');

let dist = '';

// Builds the client into `outDir` with Vite's JS API, so no public files (the masters tree) are
// copied, and an env built from scratch, so nothing else in this shell reaches the build; gives
// what the build printed.
function buildClient(outDir: string, vars: Record<string, string>): string {
  const script =
    "import { build } from 'vite'; " +
    `await build({ configLoader: 'native', mode: 'production', logLevel: 'warn', build: { outDir: ${JSON.stringify(outDir)}, emptyOutDir: true, copyPublicDir: false } })`;
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ...vars };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: CLIENT, env, encoding: 'utf-8', timeout: 170_000 });
  if (result.status !== 0) throw new Error(`The build failed (${result.status ?? result.signal}):\n${result.stderr}`);
  expect(fs.readdirSync(path.join(outDir, 'assets')).filter(name => name.endsWith('.map'))).toEqual([]);
  return `${result.stdout}${result.stderr}`;
}

interface Served { envelopes: Envelope[]; hosts: string[]; consoleErrors: string[] }

// The spec's build at ORIGIN, the ingest host recorded and answered, and everything else refused;
// `api` answers an API path first, the level page's answer being null, which crashes it.
async function serve(page: Page, api: (pathname: string) => Answer | undefined = () => undefined): Promise<Served> {
  const served: Served = { envelopes: [], hosts: [], consoleErrors: [] };
  page.on('request', request => served.hosts.push(new URL(request.url()).host));
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) served.consoleErrors.push(message.text());
  });
  // Routes run newest first, so this one only sees what the two below don't take.
  await page.route('**/*', route => route.abort());
  await page.route(`${INGEST}/**`, async route => {
    served.envelopes.push(parseEnvelope(route.request().postData() ?? ''));
    await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: {} });
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const { pathname } = new URL(route.request().url());
    const answer = api(pathname);
    if (answer) return route.fulfill(answer);
    if (pathname === `/api${LEVEL}`) return route.fulfill({ body: 'null', contentType: 'application/json' });
    if (pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: { detail: 'Not Found' } });
    const file = path.join(dist, decodeURIComponent(pathname));
    if (pathname.startsWith('/assets/') && file.startsWith(dist + path.sep) && fs.existsSync(file)) return route.fulfill({ path: file });
    if (path.extname(pathname) !== '') return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ path: path.join(dist, 'index.html'), headers: { 'content-type': 'text/html', 'content-security-policy': CSP } });
  });
  return served;
}

// Rejects the sentinel and waits for its envelope, so every report the page made before it has been sent.
async function sendSentinel(page: Page, served: Served): Promise<void> {
  const sent = page.waitForRequest(request => request.url().startsWith(INGEST) && (request.postData() ?? '').includes(SENTINEL));
  await page.evaluate(sentinel => { void Promise.reject(sentinel); }, SENTINEL);
  await sent;
  await expect.poll(() => served.envelopes.some(envelope => envelope.body.includes(SENTINEL))).toBe(true);
}

// Policy violations from the page's first script on.
async function recordViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __violations: string[] };
    w.__violations = [];
    document.addEventListener('securitypolicyviolation', e => w.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return () => page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
}

test.describe('a client built with a Sentry DSN', () => {
  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(180_000);
    dist = path.join(testInfo.project.outputDir, `sentry-envelope-build-${testInfo.workerIndex}`);
    const log = buildClient(dist, { VITE_SENTRY_DSN: DSN, RAILWAY_GIT_COMMIT_SHA: SHA });
    expect(log).not.toContain(NO_RELEASE_WARNING);
    expect(fs.readFileSync(path.join(dist, 'index.html'), 'utf-8')).toContain(`<meta name="sentry-release" content="${SHA}">`);
  });

  test('a page crash sends one envelope, with its component stack and nothing personal', async ({ page }) => {
    const served = await serve(page);
    const violations = await recordViolations(page);
    const sent = page.waitForRequest(request => request.url().startsWith(INGEST));
    await page.goto(`${ORIGIN}${LEVEL}?token=E2ESECRET&q=e2e%40example.com#frag-secret`);
    await expect(page.getByRole('heading', { name: CRASH_TITLE, exact: true })).toBeVisible();
    await sent;
    await sendSentinel(page, served);

    expect(served.envelopes, 'envelopes sent').toHaveLength(2);
    const [envelope] = served.envelopes;
    expect(envelope.items.map(item => item.header.type)).toEqual(['event']);
    const event = eventOf(envelope);
    const userAgent = await page.evaluate(() => navigator.userAgent);

    expect(event.user).toBeUndefined();
    expect(event.sdk?.settings?.infer_ip).toBe('never');
    expect([...(event.sdk?.integrations ?? [])].sort()).toEqual(['Dedupe', 'EventFilters', 'GlobalHandlers', 'HttpContext', 'LinkedErrors']);
    expect(event.request).toEqual({ url: `${ORIGIN}${LEVEL}`, headers: { 'User-Agent': userAgent } });
    expect(event.release).toBe(SHA);
    expect(event.environment).toBe('production');
    expect(event.breadcrumbs).toBeUndefined();
    expect(Object.keys(event.contexts ?? {}).filter(key => key !== 'trace')).toEqual([]);

    const values = event.exception?.values ?? [];
    expect(values.map(value => value.type).sort()).toEqual(['React ErrorBoundary TypeError', 'TypeError']);
    const crash = values.find(value => value.type === 'TypeError');
    expect(crash?.mechanism).toMatchObject({ type: 'auto.function.react.error_handler', handled: true });
    const componentStack = values.find(value => value.type === 'React ErrorBoundary TypeError');
    expect(componentStack?.stacktrace?.frames?.some(frame => frame.filename?.startsWith(`${ORIGIN}/assets/`))).toBe(true);

    for (const text of ['E2ESECRET', 'e2e@example.com', 'e2e%40example.com', 'frag-secret', 'ip_address', '"geo"', 'Referer']) {
      expect(envelope.body).not.toContain(text);
    }
    expect(served.consoleErrors, 'console errors').toHaveLength(1);
    expect(served.hosts.filter(host => host.endsWith('sentry.io'))).toEqual([]);
    expect(await violations()).toEqual([]);
  });

  test('a crash in the navbar sends one envelope, without what was typed', async ({ page }) => {
    // The search's answer with no results list crashes the navbar, outside the page's error boundary.
    const served = await serve(page, pathname => (pathname === '/api/search/' ? { json: { query: 'e2e', total: 1, results: null } } : undefined));
    await page.goto(`${ORIGIN}/no-such-page`);
    await expect(page.getByRole('heading', { name: 'Page Not Found', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Search (Ctrl+K)' }).click();
    await page.getByPlaceholder('Search…').fill('e2esearch e2e@example.com');
    await expect(page.getByRole('heading', { name: CRASH_TITLE, exact: true })).toBeVisible();
    await sendSentinel(page, served);

    expect(served.envelopes, 'envelopes sent').toHaveLength(2);
    const [envelope] = served.envelopes;
    expect(valuesOf(envelope).length).toBeGreaterThan(0);
    for (const text of ['e2esearch', 'e2e@example.com', 'e2e%40example.com', 'q=']) expect(envelope.body).not.toContain(text);
    expect(served.consoleErrors, 'console errors').toHaveLength(1);
  });

  test('secrets in an error message are masked before it is sent', async ({ page }) => {
    const served = await serve(page);
    await page.goto(`${ORIGIN}/no-such-page`);
    await expect(page.getByRole('heading', { name: 'Page Not Found', exact: true })).toBeVisible();
    const sent = page.waitForRequest(request => request.url().startsWith(INGEST));
    await page.evaluate(origin => {
      void Promise.reject(
        `failed /reset-password?token=E2ESECRET with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9.E2ESIGNATURE for e2e@example.com at ${origin}/walkthroughs/main-story/x?ref=E2EREF#comment-12`,
      );
    }, ORIGIN);
    await sent;
    // The request is seen before the route has recorded it.
    await expect.poll(() => served.envelopes.length).toBe(1);

    const [value] = valuesOf(served.envelopes[0]);
    expect(value).toContain('/reset-password?token=[Filtered]');
    expect(value).toContain('Bearer [jwt]');
    expect(value).toContain('for [email]');
    expect(value).toContain(`${ORIGIN}/walkthroughs/main-story/x`);
    for (const text of ['E2ESECRET', 'eyJ', 'E2ESIGNATURE', 'e2e@example.com', 'E2EREF', 'comment-12']) expect(served.envelopes[0].body).not.toContain(text);
  });

  test('an error from code typed into the console sends nothing', async ({ page }) => {
    const served = await serve(page);
    await page.goto(`${ORIGIN}/no-such-page`);
    await expect(page.getByRole('heading', { name: 'Page Not Found', exact: true })).toBeVisible();
    // A timer's throw reaches window.onerror, as console code does, with frames in no bundle file.
    await page.evaluate(() => { setTimeout(() => { throw new Error('typed /reset-password?token=E2ESECRET'); }, 0); });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
    await sendSentinel(page, served);

    expect(served.envelopes.map(envelope => envelope.body.includes(SENTINEL))).toEqual([true]);
  });

  test('a Contents observer the browser refuses is reported once a page load, and the page stays', async ({ page }) => {
    const served = await serve(page, pathname => (pathname === '/api/walkthroughs/main-story' ? { json: [] } : undefined));
    let release = (): void => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`${ORIGIN}/api${REFUSED}`, async route => {
      await held;
      await route.fulfill({ json: REFUSED_WALKTHROUGH });
    });
    // A bound native constructor adds no frame, so the refusal comes from the site's own call, as an engine's would.
    // The hook's band is the app's only observer, so nothing else is refused.
    await page.addInitScript(() => {
      window.IntersectionObserver = IntersectionObserver.bind(null, () => {}, { rootMargin: '--1px 0px -80% 0px' }) as unknown as typeof IntersectionObserver;
    });
    const sent = page.waitForRequest(request => request.url().startsWith(INGEST));
    await page.goto(`${ORIGIN}${REFUSED}`);
    await sent;
    await sendSentinel(page, served);

    // Refused again once the walkthrough lands: after the sentinel, so Dedupe would let a second report through.
    release();
    await expect(page.getByRole('heading', { level: 1, name: 'E2E Refused', exact: true })).toBeVisible();
    const after = `${SENTINEL}-after`;
    const sentAfter = page.waitForRequest(request => request.url().startsWith(INGEST) && (request.postData() ?? '').includes(after));
    await page.evaluate(sentinel => { void Promise.reject(sentinel); }, after);
    await sentAfter;
    await expect.poll(() => served.envelopes.some(envelope => envelope.body.includes(after))).toBe(true);

    const kinds = served.envelopes.map(envelope => (envelope.body.includes(after) ? 'after' : envelope.body.includes(SENTINEL) ? 'sentinel' : 'refused'));
    expect(kinds).toEqual(['refused', 'sentinel', 'after']);
    const [refusal] = eventOf(served.envelopes[0]).exception?.values ?? [];
    expect(refusal?.value).toContain('rootMargin');
    expect(refusal?.mechanism).toMatchObject({ type: 'auto.browser.global_handlers.onerror', handled: false });
    expect(refusal?.stacktrace?.frames?.some(frame => frame.filename?.startsWith(`${ORIGIN}/assets/`))).toBe(true);
    await expect(page.getByRole('heading', { name: CRASH_TITLE, exact: true })).toHaveCount(0);
  });

  const quiet: { name: string; address: string; heading: string; api?: (pathname: string) => Answer | undefined }[] = [
    { name: 'the 404 page', address: '/no-such-page', heading: 'Page Not Found' },
    { name: 'the home page', address: '/', heading: 'Stellar Blade Guide' },
    {
      name: "the API's own 404 for a walkthrough",
      address: '/walkthroughs/main-story/no-such-walkthrough',
      heading: 'Page Not Found',
      api: pathname => (pathname === '/api/walkthroughs/main-story' ? { json: [] } : undefined),
    },
    { name: 'a Cloudflare challenge', address: LEVEL, heading: 'Security Check', api: pathname => (pathname === `/api${LEVEL}` ? EDGE.challenge403() : undefined) },
  ];
  for (const { name, address, heading, api } of quiet) {
    test(`${name} sends nothing`, async ({ page }) => {
      const served = await serve(page, api);
      await page.goto(`${ORIGIN}${address}`);
      await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
      await sendSentinel(page, served);
      expect(served.envelopes.map(envelope => envelope.body.includes(SENTINEL))).toEqual([true]);
    });
  }

  test("the site still runs when the SDK can't start", async ({ page }) => {
    const served = await serve(page);
    // The SDK's global carrier refuses every read and write, so starting the client throws.
    await page.addInitScript(() => {
      Object.defineProperty(window, '__SENTRY__', {
        get() { throw new Error('carrier refused'); },
        set() { throw new Error('carrier refused'); },
      });
    });
    await page.goto(`${ORIGIN}/no-such-page`);
    await expect(page.getByRole('heading', { name: 'Page Not Found', exact: true })).toBeVisible();
    expect(served.envelopes).toEqual([]);
    // sentry.ts logs what stopped it, as a build with no DSN would have no line at all.
    expect(served.consoleErrors.map(line => line.split('\n')[0])).toEqual(['Error: carrier refused']);
  });

  test('the SDK wraps nothing the app uses', async ({ page }) => {
    await serve(page);
    await page.addInitScript(() => {
      (window as unknown as { __natives: Record<string, unknown> }).__natives = {
        fetch: window.fetch,
        pushState: History.prototype.pushState,
        replaceState: History.prototype.replaceState,
        addEventListener: EventTarget.prototype.addEventListener,
        removeEventListener: EventTarget.prototype.removeEventListener,
        setTimeout: window.setTimeout,
        setInterval: window.setInterval,
        requestAnimationFrame: window.requestAnimationFrame,
        consoleError: console.error,
        consoleLog: console.log,
        consoleWarn: console.warn,
        xhrOpen: XMLHttpRequest.prototype.open,
        xhrSend: XMLHttpRequest.prototype.send,
      };
    });
    await page.goto(`${ORIGIN}/no-such-page`);
    await expect(page.getByRole('heading', { name: 'Page Not Found', exact: true })).toBeVisible();
    const changed = await page.evaluate(() => {
      const natives = (window as unknown as { __natives: Record<string, unknown> }).__natives;
      const now: Record<string, unknown> = {
        fetch: window.fetch,
        pushState: History.prototype.pushState,
        replaceState: History.prototype.replaceState,
        addEventListener: EventTarget.prototype.addEventListener,
        removeEventListener: EventTarget.prototype.removeEventListener,
        setTimeout: window.setTimeout,
        setInterval: window.setInterval,
        requestAnimationFrame: window.requestAnimationFrame,
        consoleError: console.error,
        consoleLog: console.log,
        consoleWarn: console.warn,
        xhrOpen: XMLHttpRequest.prototype.open,
        xhrSend: XMLHttpRequest.prototype.send,
      };
      return Object.keys(natives).filter(name => natives[name] !== now[name]);
    });
    expect(changed).toEqual([]);
  });
});

test.describe('a client built with a Sentry DSN and no commit SHA', () => {
  let log = '';
  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(180_000);
    dist = path.join(testInfo.project.outputDir, `sentry-envelope-build-nosha-${testInfo.workerIndex}`);
    log = buildClient(dist, { VITE_SENTRY_DSN: DSN });
  });

  test('builds with a warning that holds no value, and reports with no release', async ({ page }) => {
    expect(log).toContain(NO_RELEASE_WARNING);
    expect(log).not.toContain('publickey0');
    expect(fs.readFileSync(path.join(dist, 'index.html'), 'utf-8')).not.toContain('sentry-release');

    const served = await serve(page);
    const sent = page.waitForRequest(request => request.url().startsWith(INGEST));
    await page.goto(`${ORIGIN}${LEVEL}`);
    await expect(page.getByRole('heading', { name: CRASH_TITLE, exact: true })).toBeVisible();
    await sent;
    await sendSentinel(page, served);

    expect(served.envelopes, 'envelopes sent').toHaveLength(2);
    expect(valuesOf(served.envelopes[0]).length).toBeGreaterThan(0);
    for (const envelope of served.envelopes) {
      expect(eventOf(envelope).release).toBeUndefined();
      expect(envelope.body).not.toContain('"release"');
    }
  });
});

test.describe('client/dist, built with no Sentry variables', () => {
  test.beforeAll(() => expectCurrentBuild());

  test('holds no Sentry SDK and no release tag', () => {
    const dir = path.join(CLIENT, 'dist');
    const entries = fs.readdirSync(path.join(dir, 'assets')).filter(name => /^index-.*\.js$/.test(name));
    expect(entries).toHaveLength(1);
    const script = fs.readFileSync(path.join(dir, 'assets', entries[0]), 'utf-8');
    // The SDK's own names (its __SENTRY__ carrier, BrowserClient's "sentry.javascript.browser", its
    // package names), not the word, which the privacy policy's text puts in the entry script.
    for (const name of ['__SENTRY__', 'sentry.javascript', '@sentry/']) {
      expect(script.includes(name), `the entry script holds ${name}`).toBe(false);
    }
    expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf-8')).not.toContain('sentry-release');
  });
});
