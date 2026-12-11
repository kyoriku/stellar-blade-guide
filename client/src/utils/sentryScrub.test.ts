import { describe, expect, it } from 'vitest'
import type { ErrorEvent } from '@sentry/react'
import { allowUrlsFor, apiPath, DENY_URLS, isSiteError, scrubBreadcrumb, scrubEvent, scrubText, stripUrl } from './sentryScrub'

const ORIGIN = 'https://stellarbladeguide.com'
// A made-up token in a JWT's shape: header, payload and signature.
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9.c2lnbmF0dXJl'

describe('stripUrl', () => {
  it('drops the query and the fragment', () => {
    expect(stripUrl(`${ORIGIN}/reset-password?token=abc123#top`)).toBe(`${ORIGIN}/reset-password`)
    expect(stripUrl('/levels/eidos-7#comments')).toBe('/levels/eidos-7')
  })

  it('leaves a name with neither alone', () => {
    expect(stripUrl('<anonymous>')).toBe('<anonymous>')
  })
})

describe('scrubText', () => {
  it('drops the tail of a reset link', () => {
    expect(scrubText(`Failed: ${ORIGIN}/reset-password?token=abc123`)).toBe(`Failed: ${ORIGIN}/reset-password`)
    expect(scrubText('Failed to open /reset-password?token=abc123')).toBe('Failed to open /reset-password?token=[Filtered]')
  })

  it("masks the OAuth callback's token and the provider's code and state", () => {
    expect(scrubText(`/oauth/callback?token=${JWT}`)).toBe('/oauth/callback?token=[Filtered]')
    expect(scrubText(`${ORIGIN}/api/auth/google/callback?code=4/0Ab&state=xyz`)).toBe(`${ORIGIN}/api/auth/google/callback`)
    expect(scrubText('/api/auth/google/callback?code=4/0Ab&state=xyz')).toBe('/api/auth/google/callback?code=[Filtered]&state=[Filtered]')
  })

  it('masks any parameter whose name ends in token', () => {
    expect(scrubText('access_token=aaa refresh_token=bbb')).toBe('access_token=[Filtered] refresh_token=[Filtered]')
  })

  it("masks a refused sign-in's parameters", () => {
    expect(scrubText('/login?oauth_error=has-password&provider=google')).toBe('/login?oauth_error=[Filtered]&provider=[Filtered]')
  })

  it('masks a search, an address in it included', () => {
    expect(scrubText('/api/search/?q=ann%40example.com&limit=20')).toBe('/api/search/?q=[Filtered]&limit=20')
  })

  it('drops the fragment of a return path', () => {
    expect(scrubText(`${ORIGIN}/walkthroughs/main-story/eve-protocol#comments`)).toBe(`${ORIGIN}/walkthroughs/main-story/eve-protocol`)
    expect(scrubText(`see ${ORIGIN}/levels/eidos-7#comment-12 now`)).toBe(`see ${ORIGIN}/levels/eidos-7 now`)
  })

  it('drops the query from a run of schemes', () => {
    expect(scrubText('http://http://x?secret=1')).toBe('http://http://x')
  })

  it('leaves names that only end like a secret one', () => {
    expect(scrubText('status_code=500 faq=1 postcode=K1A')).toBe('status_code=500 faq=1 postcode=K1A')
  })

  it('masks a bare JWT', () => {
    expect(scrubText(`Bearer ${JWT}`)).toBe('Bearer [jwt]')
  })

  it('masks a JWT cut short after its payload starts', () => {
    expect(scrubText(`Bearer ${JWT.slice(0, 30)}`)).toBe('Bearer [jwt]')
  })

  it('masks email addresses, escaped and look-alike at signs included', () => {
    expect(scrubText('from ann@example.com, ann%40example.com, ann＠example.com, ann﹫example.com'))
      .toBe('from [email], [email], [email], [email]')
    expect(scrubText('cut short: ann@exa')).toBe('cut short: [email]')
  })

  it('leaves an at sign with nothing before it', () => {
    expect(scrubText('GET /api/users/@me failed')).toBe('GET /api/users/@me failed')
    expect(scrubText('email me @ noon')).toBe('email me @ noon')
  })

  it("leaves the API's 404 text as it is", () => {
    expect(scrubText('Walkthrough not found')).toBe('Walkthrough not found')
  })

  // A pattern that backtracks would hold the page for seconds on these.
  it.each([
    ['a long word', 'a'.repeat(200_000)],
    ['percent signs', 'a%'.repeat(100_000)],
    ['repeated token=', 'token='.repeat(30_000)],
    ['a JWT start with no dots', 'eyJ' + 'a'.repeat(200_000)],
    ['a run of JWT starts', 'eyJ'.repeat(70_000)],
    ['an address with no query', 'https://x/' + 'a'.repeat(200_000)],
    ['a run of schemes', 'http://'.repeat(30_000)],
    ['repeated at signs', 'a@'.repeat(100_000)],
    ['repeated escaped at signs', 'a%40'.repeat(50_000)],
  ])('stays fast on %s', (_name, text) => {
    const start = performance.now()
    scrubText(text)
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('apiPath', () => {
  it("keeps this site's API path with generic ids and no query", () => {
    expect(apiPath('/api/levels/eidos-7', ORIGIN)).toBe('/api/levels/eidos-7')
    expect(apiPath(`${ORIGIN}/api/search/?q=ann`, ORIGIN)).toBe('/api/search/')
    expect(apiPath('https://STELLARBLADEGUIDE.com/api/admin/users/42/email', ORIGIN)).toBe('/api/admin/users/:id/email')
    expect(apiPath('/api/comments/walkthrough/12?x=1', ORIGIN)).toBe('/api/comments/walkthrough/:id')
    expect(apiPath('/api/progress/7', ORIGIN)).toBe('/api/progress/:id')
  })

  it('gives null for another site, a page or a look-alike path', () => {
    expect(apiPath('https://evil.test/api/levels/x', ORIGIN)).toBeNull()
    expect(apiPath('/levels/eidos-7', ORIGIN)).toBeNull()
    expect(apiPath('/apiary', ORIGIN)).toBeNull()
  })
})

describe('scrubBreadcrumb', () => {
  it("keeps an API call's method, path and status, and nothing else", () => {
    expect(scrubBreadcrumb({
      category: 'fetch',
      type: 'http',
      level: 'error',
      timestamp: 1,
      data: { method: 'GET', url: '/api/walkthroughs/main-story/nope', status_code: 404, request_body_size: 10 },
    }, ORIGIN)).toEqual({
      category: 'fetch',
      type: 'http',
      level: 'error',
      timestamp: 1,
      data: { method: 'GET', url: '/api/walkthroughs/main-story/nope', status_code: 404 },
    })
  })

  it("drops a search's query", () => {
    const crumb = scrubBreadcrumb({ category: 'xhr', data: { method: 'GET', url: `${ORIGIN}/api/search/?q=ann%40example.com`, status_code: 200 } }, ORIGIN)
    expect(crumb?.data).toEqual({ method: 'GET', url: '/api/search/', status_code: 200 })
  })

  it.each([
    { category: 'navigation', data: { from: '/reset-password?token=abc', to: '/login' } },
    { category: 'ui.click', message: 'button[aria-label="Delete ann"]' },
    { category: 'console', message: 'ann@example.com' },
    { category: 'sentry.event', message: 'an earlier event' },
    { category: 'fetch', data: { method: 'GET', url: 'https://static.cloudflareinsights.com/beacon.min.js' } },
  ])('drops $category breadcrumbs that are not API calls', (crumb) => {
    expect(scrubBreadcrumb(crumb, ORIGIN)).toBeNull()
  })
})

describe('scrubEvent', () => {
  // Built as the SDK hands an event to beforeSend, with every field the rebuild must drop.
  function crashEvent(): ErrorEvent {
    return {
      type: undefined,
      event_id: 'e'.repeat(32),
      timestamp: 1765324800,
      level: 'error',
      platform: 'javascript',
      release: '0123456789abcdef0123456789abcdef01234567',
      environment: 'production',
      sdk: { name: 'sentry.javascript.browser', version: '11.23.0' },
      user: { id: '42', email: 'ann@example.com', ip_address: '203.0.113.9', geo: { city: 'Ottawa' } },
      extra: { __serialized__: { email: 'ann@example.com' } },
      tags: { username: 'annwyn' },
      contexts: { trace: { trace_id: 't'.repeat(32), span_id: 's'.repeat(16) }, culture: { locale: 'en-CA', timezone: 'America/Toronto' } },
      request: {
        url: `${ORIGIN}/reset-password?token=abc123#x`,
        headers: { 'User-Agent': 'Mozilla/5.0 (test)', Referer: `${ORIGIN}/login?oauth_error=failed`, Cookie: 'refresh_token=abc' },
      },
      exception: {
        values: [{
          type: 'TypeError',
          value: `Cannot read properties of null (reading 'locations') at ${ORIGIN}/levels/eidos-7?token=abc123 for ann@example.com`,
          mechanism: { type: 'auto.function.react.error_handler', handled: true, data: { function: 'x' } },
          stacktrace: {
            frames: [{
              filename: `${ORIGIN}/assets/index-abc.js?v=1`,
              abs_path: `${ORIGIN}/assets/index-abc.js?v=1`,
              function: 'LevelDetailPage',
              lineno: 1,
              colno: 2,
              in_app: true,
              vars: { email: 'ann@example.com' },
              pre_context: ['const email = "ann@example.com"'],
              context_line: 'throw',
            }],
          },
        }],
      },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/reset-password?token=abc123', to: '/login' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', url: `${ORIGIN}/api/levels/eidos-7`, status_code: 200 } },
      ],
      modules: { react: '19.2.7' },
      server_name: 'laptop',
    }
  }

  it('keeps only the allowed fields, scrubbed', () => {
    expect(scrubEvent(crashEvent(), ORIGIN)).toEqual({
      type: undefined,
      event_id: 'e'.repeat(32),
      timestamp: 1765324800,
      level: 'error',
      platform: 'javascript',
      release: '0123456789abcdef0123456789abcdef01234567',
      environment: 'production',
      sdk: { name: 'sentry.javascript.browser', version: '11.23.0' },
      contexts: { trace: { trace_id: 't'.repeat(32), span_id: 's'.repeat(16) } },
      request: { url: `${ORIGIN}/reset-password`, headers: { 'User-Agent': 'Mozilla/5.0 (test)' } },
      exception: {
        values: [{
          type: 'TypeError',
          value: `Cannot read properties of null (reading 'locations') at ${ORIGIN}/levels/eidos-7 for [email]`,
          mechanism: { type: 'auto.function.react.error_handler', handled: true },
          stacktrace: {
            frames: [{
              filename: `${ORIGIN}/assets/index-abc.js`,
              abs_path: `${ORIGIN}/assets/index-abc.js`,
              function: 'LevelDetailPage',
              lineno: 1,
              colno: 2,
              in_app: true,
            }],
          },
        }],
      },
      breadcrumbs: [{ category: 'fetch', type: 'http', data: { method: 'GET', url: '/api/levels/eidos-7', status_code: 200 } }],
    })
  })

  it('leaves no secret, address or personal field in what is sent', () => {
    const sent = JSON.stringify(scrubEvent(crashEvent(), ORIGIN))
    for (const secret of ['abc123', 'ann@example.com', 'annwyn', '203.0.113.9', 'Ottawa', 'Referer', 'Cookie', 'refresh_token', 'oauth_error', 'en-CA', 'laptop', '19.2.7']) {
      expect(sent).not.toContain(secret)
    }
  })

  it('scrubs a rejection that has no stack', () => {
    const event: ErrorEvent = {
      type: undefined,
      exception: { values: [{ type: 'UnhandledRejection', value: 'Non-Error promise rejection captured with value: /reset-password?token=abc123 ann@example.com' }] },
    }
    expect(scrubEvent(event, ORIGIN).exception?.values?.[0].value)
      .toBe('Non-Error promise rejection captured with value: /reset-password?token=[Filtered] [email]')
  })

  it("strips the 404 page's address and keeps its API call", () => {
    const event: ErrorEvent = {
      type: undefined,
      request: { url: `${ORIGIN}/walkthroughs/main-story/nope?fbclid=abc#comments` },
      breadcrumbs: [{ category: 'fetch', data: { method: 'GET', url: '/api/walkthroughs/main-story/nope', status_code: 404 } }],
    }
    const scrubbed = scrubEvent(event, ORIGIN)
    expect(scrubbed.request?.url).toBe(`${ORIGIN}/walkthroughs/main-story/nope`)
    expect(scrubbed.breadcrumbs).toEqual([{ category: 'fetch', data: { method: 'GET', url: '/api/walkthroughs/main-story/nope', status_code: 404 } }])
  })

  it('drops a field it does not know', () => {
    const event = { type: undefined, message: 'x', newField: 'ann@example.com' } as ErrorEvent
    expect(JSON.stringify(scrubEvent(event, ORIGIN))).not.toContain('newField')
  })
})

describe('isSiteError', () => {
  const event = (...filenames: (string | undefined)[][]): ErrorEvent => ({
    type: undefined,
    exception: { values: filenames.map((names) => ({ type: 'Error', stacktrace: { frames: names.map((filename) => ({ filename })) } })) },
  })

  it('keeps an error with a frame in the bundle', () => {
    expect(isSiteError(event([`${ORIGIN}/assets/index-abc.js`]), ORIGIN)).toBe(true)
  })

  it("keeps a crash whose component stack's frames are anonymous", () => {
    expect(isSiteError(event([`${ORIGIN}/assets/index-abc.js`], ['<anonymous>', `${ORIGIN}/assets/index-abc.js`]), ORIGIN)).toBe(true)
  })

  it('keeps an error with no frames, such as a rejection with a string reason', () => {
    expect(isSiteError({ type: undefined, exception: { values: [{ type: 'UnhandledRejection', value: 'x' }] } }, ORIGIN)).toBe(true)
    expect(isSiteError({ type: undefined, message: 'x' }, ORIGIN)).toBe(true)
  })

  it.each([
    ['code run from the console', [['<anonymous>']]],
    ['a frame with no file name', [['']]],
    ['a frame with no file name at all', [[undefined]]],
    ['an inline script on the page', [[`${ORIGIN}/reset-password?token=abc123`]]],
    ["another site's bundle", [['https://stellarbladeguide.com.evil.test/assets/index-abc.js']]],
    ['an extension', [['chrome-extension://abc/content.js', '[native code]']]],
  ])('drops an error from %s', (_name, filenames) => {
    expect(isSiteError(event(...filenames), ORIGIN)).toBe(false)
  })
})

describe('allowUrlsFor and DENY_URLS', () => {
  it("matches only the bundle on the page's own origin", () => {
    const [allow] = allowUrlsFor(ORIGIN)
    expect(allow.test(`${ORIGIN}/assets/index-abc.js`)).toBe(true)
    expect(allow.test('https://stellarbladeguide.com.evil.test/assets/x.js')).toBe(false)
    expect(allow.test('https://stellarbladeguideXcom/assets/x.js')).toBe(false)
    expect(allow.test('https://www.stellarbladeguide.com/assets/x.js')).toBe(false)
    expect(allow.test(`${ORIGIN}/levels/eidos-7`)).toBe(false)
  })

  it('escapes a loopback origin with a port', () => {
    const [allow] = allowUrlsFor('http://127.0.0.1:41799')
    expect(allow.test('http://127.0.0.1:41799/assets/index-abc.js')).toBe(true)
    expect(allow.test('http://127.0.0.1:417990/assets/index-abc.js')).toBe(false)
  })

  it('matches extension schemes only', () => {
    const [deny] = DENY_URLS
    for (const url of ['chrome-extension://a/b.js', 'moz-extension://a/b.js', 'ms-browser-extension://a/b.js', 'safari-extension://a/b.js', 'safari-web-extension://a/b.js']) {
      expect(deny.test(url)).toBe(true)
    }
    expect(deny.test(`${ORIGIN}/assets/index-abc.js`)).toBe(false)
  })
})
