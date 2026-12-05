import { describe, it, expect } from 'vitest'
import { returnPath } from './returnPath'

// The login page navigates here after a password sign-in and stores it for a
// provider sign-in, and every writer stores a raw pathname, which a comment
// form's Sign in follows with #comments. The contract pinned here is that an
// auth page never comes back: the navbar's Sign in renders on those pages, so
// "/register" is an ordinary thing to have stored.

describe('returnPath', () => {
  it('sends the five auth pages home', () => {
    for (const path of ['/login', '/register', '/forgot-password', '/reset-password', '/oauth/callback']) {
      expect(returnPath(path)).toBe('/')
    }
  })

  it('matches an auth page the way the router does: any case, trailing slashes ignored', () => {
    // react-router compiles routes case-insensitively and with a trailing \/*$,
    // so these spellings render the auth page while location.pathname keeps them raw.
    expect(returnPath('/Login')).toBe('/')
    expect(returnPath('/register/')).toBe('/')
    expect(returnPath('/OAUTH/callback//')).toBe('/')
  })

  it('judges an auth page by its path alone, whatever follows it', () => {
    for (const path of ['/login#comments', '/Register/#comments', '/reset-password?token=abc', '/oauth/callback?token=x']) {
      expect(returnPath(path)).toBe('/')
    }
    expect(returnPath('/login-help#comments')).toBe('/login-help#comments')
  })

  it('reads the path as the landing renders it: runs of slashes collapsed, each segment decoded', () => {
    // navigate lands //login on /login, and the router matches /%6Cogin as /login.
    for (const path of ['/%6Cogin', '/%6cogin#comments', '//login', '//oauth//callback?token=x']) {
      expect(returnPath(path)).toBe('/')
    }
    // The router shows its 404 page for these: a decoded ? or # stays in the path, a decoded
    // slash stays inside its segment, and a path that doesn't decode is matched as written.
    for (const path of ['/login%3Fx', '/login%23x', '/oauth%2Fcallback', '/%E0%A4%A']) {
      expect(returnPath(path)).toBe(path)
    }
    // Any other page passes through as stored, for navigate to collapse.
    expect(returnPath('//levels/eidos-7#comments')).toBe('//levels/eidos-7#comments')
  })

  it('defaults to home when nothing was stored', () => {
    expect(returnPath(undefined)).toBe('/')
    expect(returnPath(null)).toBe('/')
    expect(returnPath('')).toBe('/')
  })

  it('passes every other path through untouched', () => {
    expect(returnPath('/levels/eidos-7')).toBe('/levels/eidos-7')
    expect(returnPath('/progress')).toBe('/progress')
    expect(returnPath('/')).toBe('/')
    // Not an auth page: the router renders the 404 page for it.
    expect(returnPath('/login-help')).toBe('/login-help')
    // A hash or search survives, whichever a writer appends.
    expect(returnPath('/walkthroughs/main-story/eidos-7#camp')).toBe('/walkthroughs/main-story/eidos-7#camp')
    expect(returnPath('/levels/eidos-7?x=1')).toBe('/levels/eidos-7?x=1')
  })

  it('keeps the comments anchor a comment form stores, on every kind of page with a thread', () => {
    for (const path of [
      '/walkthroughs/main-story/eye-of-the-hurricane#comments',
      '/levels/eidos-7#comments',
      '/cosmetics/nano-suits#comments',
    ]) {
      expect(returnPath(path)).toBe(path)
    }
  })
})
