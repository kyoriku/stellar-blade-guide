import { afterEach, describe, it, expect, vi } from 'vitest'
import type { NavigateFunction } from 'react-router-dom'
import { startEntry, replaceRoute, writeEntryState, entryNow, stillOn, landFrom, skippedLanding, ENTRY_ID, type HistoryLike } from './historyEntry'

// A stand-in for the browser's history: each write is recorded with its arguments.
function fakeHistory(state: unknown, { throws = false } = {}) {
  const writes: unknown[][] = []
  const history = {
    state,
    replaceState(...args: unknown[]) {
      writes.push(args)
      if (throws) throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError')
      history.state = args[0]
    },
  }
  return { history: history as unknown as HistoryLike & { state: unknown }, writes }
}

describe('the start-up write', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('gives a fresh entry index 0 and an id, in one write that keeps the address', () => {
    const { history, writes } = fakeHistory(null)
    startEntry(null, history)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toHaveLength(2)
    const state = history.state as Record<string, unknown>
    expect(state.idx).toBe(0)
    expect(typeof state[ENTRY_ID]).toBe('string')
    expect((state[ENTRY_ID] as string).length).toBeGreaterThan(8)
  })

  it('keeps what an entry with no index already holds', () => {
    const { history } = fakeHistory({ usr: { from: '/login' } })
    startEntry(null, history)
    expect(history.state).toMatchObject({ usr: { from: '/login' }, idx: 0 })
  })

  it('writes nothing for an entry React Router has stamped', () => {
    for (const state of [{ idx: 0, [ENTRY_ID]: 'f1rst' }, { idx: 3, key: 'k3j2x9' }, { idx: 0 }]) {
      const { history, writes } = fakeHistory(state)
      startEntry(null, history)
      expect(writes).toEqual([])
    }
  })

  it('rewrites the address in the same write, with the id', () => {
    const { history, writes } = fakeHistory(null)
    startEntry('/levels/eidos-7?x=1#parking-tower', history)
    expect(writes).toHaveLength(1)
    expect(writes[0][2]).toBe('/levels/eidos-7?x=1#parking-tower')
    expect(history.state).toMatchObject({ idx: 0 })
    expect(typeof (history.state as Record<string, unknown>)[ENTRY_ID]).toBe('string')
  })

  it('rewrites only the address of a stamped entry, keeping its state', () => {
    const state = { idx: 2, key: 'k3j2x9', usr: null }
    const { history, writes } = fakeHistory(state)
    startEntry('/levels/eidos-7', history)
    expect(writes).toEqual([[state, '', '/levels/eidos-7']])
  })

  it("uses the Navigation API's key for the entry as its id, which a reload keeps", () => {
    vi.stubGlobal('window', { navigation: { currentEntry: { key: 'nav-1' } } })
    const { history } = fakeHistory(null)
    startEntry(null, history)
    expect((history.state as Record<string, unknown>)[ENTRY_ID]).toBe('nav-1')
  })

  it('uses the address as the id on a reload with no Navigation API, the lowercase one when it rewrites it', () => {
    vi.stubGlobal('window', { location: new URL('https://example.com/Levels/Eidos-7#parking-tower') })
    vi.stubGlobal('performance', { getEntriesByType: () => [{ type: 'reload' }] })
    const plain = fakeHistory(null)
    startEntry(null, plain.history)
    expect((plain.history.state as Record<string, unknown>)[ENTRY_ID]).toBe('/Levels/Eidos-7#parking-tower')
    const rewritten = fakeHistory(null)
    startEntry('/levels/eidos-7#parking-tower', rewritten.history)
    expect((rewritten.history.state as Record<string, unknown>)[ENTRY_ID]).toBe('/levels/eidos-7#parking-tower')
  })

  it('takes the address on a Back or Forward, never on a new visit, with no Navigation API', () => {
    vi.stubGlobal('window', { location: new URL('https://example.com/levels/eidos-7#parking-tower') })
    vi.stubGlobal('performance', { getEntriesByType: () => [{ type: 'back_forward' }] })
    const back = fakeHistory(null)
    startEntry(null, back.history)
    expect((back.history.state as Record<string, unknown>)[ENTRY_ID]).toBe('/levels/eidos-7#parking-tower')
    vi.stubGlobal('performance', { getEntriesByType: () => [{ type: 'navigate' }] })
    const visit = fakeHistory(null)
    startEntry(null, visit.history)
    const id = (visit.history.state as Record<string, unknown>)[ENTRY_ID]
    expect(typeof id).toBe('string')
    expect(id).not.toBe('/levels/eidos-7#parking-tower')
  })

  it('gives each visit its own id', () => {
    const ids = new Set<unknown>()
    for (let i = 0; i < 50; i++) {
      const { history } = fakeHistory(null)
      startEntry(null, history)
      ids.add((history.state as Record<string, unknown>)[ENTRY_ID])
    }
    expect(ids.size).toBe(50)
  })

  it('never throws when the browser refuses the write', () => {
    const { history, writes } = fakeHistory(null, { throws: true })
    expect(() => startEntry('/levels/eidos-7', history)).not.toThrow()
    expect(writes).toHaveLength(1)
  })
})

describe("a write to the entry's state", () => {
  it('writes the state and keeps the address', () => {
    const { history, writes } = fakeHistory({ key: 'k1', idx: 3, usr: null })
    writeEntryState(history, { key: 'k1', idx: 3, usr: { sbFilters: { v: 1 } } })
    expect(writes).toEqual([[{ key: 'k1', idx: 3, usr: { sbFilters: { v: 1 } } }, '']])
  })

  it('never throws when the browser refuses the write', () => {
    const { history, writes } = fakeHistory({ key: 'k1', idx: 3, usr: null }, { throws: true })
    expect(() => writeEntryState(history, { key: 'k1' })).not.toThrow()
    expect(writes).toHaveLength(1)
    expect(history.state).toEqual({ key: 'k1', idx: 3, usr: null })
  })
})

// A router whose replace throws as Safari's does past its limit, or one that works.
function fakeNavigate(refuse: boolean | DOMException) {
  const calls: unknown[][] = []
  const navigate = ((...args: unknown[]) => {
    calls.push(args)
    if (refuse instanceof DOMException) throw refuse
    if (refuse) throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError')
  }) as unknown as NavigateFunction
  return { navigate, calls }
}

// The browser's address, with each load it is asked for recorded.
function stubAddress(href: string, { throws = false } = {}) {
  const loads: string[] = []
  const url = new URL(href)
  vi.stubGlobal('window', {
    location: {
      href: url.href, origin: url.origin, pathname: url.pathname,
      replace(next: string) {
        loads.push(next)
        if (throws) throw new Error('refused')
      },
    },
  })
  return loads
}

describe("the router's replace", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('replaces through the router with the options given, and loads nothing when it works', () => {
    const loads = stubAddress('https://example.com/login')
    const { navigate, calls } = fakeNavigate(false)
    replaceRoute(navigate, '/levels/eidos-7', { state: { sbArrival: true } })
    expect(calls).toEqual([['/levels/eidos-7', { state: { sbArrival: true }, replace: true }]])
    expect(loads).toEqual([])
  })

  it('loads the address in place of a refused replace', () => {
    const loads = stubAddress('https://example.com/login')
    replaceRoute(fakeNavigate(true).navigate, '/walkthroughs/main-story/eve-protocol#comments')
    expect(loads).toEqual(['https://example.com/walkthroughs/main-story/eve-protocol#comments'])
  })

  it('takes an address given as parts', () => {
    const loads = stubAddress('https://example.com/Levels/Eidos-7?x=1')
    replaceRoute(fakeNavigate(true).navigate, { pathname: '/levels/eidos-7', search: '?x=1', hash: '#parking-tower' })
    expect(loads).toEqual(['https://example.com/levels/eidos-7?x=1#parking-tower'])
  })

  it('keeps a refused load on this site, whatever the address says', () => {
    for (const to of ['//example.org/x', '/\\example.org/x', 'https://example.org/x', '\\example.org']) {
      const loads = stubAddress('https://example.com/login')
      replaceRoute(fakeNavigate(true).navigate, to)
      expect(loads).toHaveLength(1)
      expect(new URL(loads[0]).origin).toBe('https://example.com')
    }
  })

  it("doesn't reload the page already open, though it may land on its fragment", () => {
    const same = stubAddress('https://example.com/levels/eidos-7#parking-tower')
    replaceRoute(fakeNavigate(true).navigate, '/levels/eidos-7')
    expect(same).toEqual([])
    const fragment = stubAddress('https://example.com/levels/eidos-7')
    replaceRoute(fakeNavigate(true).navigate, '/levels/eidos-7#parking-tower')
    expect(fragment).toEqual(['https://example.com/levels/eidos-7#parking-tower'])
    const query = stubAddress('https://example.com/levels/eidos-7?fbclid=1')
    replaceRoute(fakeNavigate(true).navigate, '/levels/eidos-7')
    expect(query).toEqual(['https://example.com/levels/eidos-7'])
  })

  it("leaves the page as it is for a refusal it's told to stay through", () => {
    const loads = stubAddress('https://example.com/login?oauth_error=failed')
    replaceRoute(fakeNavigate(true).navigate, { pathname: '/login' }, {}, 'stay')
    expect(loads).toEqual([])
  })

  it('never throws, even when the load is refused too', () => {
    stubAddress('https://example.com/login', { throws: true })
    expect(() => replaceRoute(fakeNavigate(true).navigate, '/')).not.toThrow()
  })

  it("lets through state the browser can't copy, as the router's push does", () => {
    const loads = stubAddress('https://example.com/login')
    const clone = new DOMException('could not be cloned', 'DataCloneError')
    expect(() => replaceRoute(fakeNavigate(clone).navigate, '/')).toThrow(clone)
    expect(loads).toEqual([])
  })
})

// The browser on `path`, in an entry React Router keyed `key` (none for 'default').
function stubEntry(path: string, key?: string) {
  const url = new URL(path, 'https://example.com')
  vi.stubGlobal('window', {
    history: { state: key === undefined ? { idx: 0 } : { key, idx: 1 } },
    location: { href: url.href, origin: url.origin, pathname: url.pathname, replace() {} },
  })
}

describe('a landing that waits on an answer', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('names the entry the browser is on by its key and path', () => {
    stubEntry('/login?x=1#top', 'k1')
    expect(entryNow()).toEqual({ key: 'k1', path: '/login' })
    stubEntry('/login')
    expect(entryNow()).toEqual({ key: 'default', path: '/login' })
  })

  it('counts the page as still open in any entry of it, a replaced one or a typed fragment', () => {
    stubEntry('/login', 'k1')
    const entry = entryNow()
    stubEntry('/login', 'k2')
    expect(stillOn(entry)).toBe(true)
    stubEntry('/login#form')
    expect(stillOn(entry)).toBe(true)
    stubEntry('/levels', 'k3')
    expect(stillOn(entry)).toBe(false)
  })

  it('lands while the browser still shows the page, and notes nothing', () => {
    stubEntry('/login', 'land1')
    const entry = entryNow()
    const { navigate, calls } = fakeNavigate(false)
    landFrom(entry, navigate, '/levels/eidos-7', { sbArrival: true })
    expect(calls).toEqual([['/levels/eidos-7', { state: { sbArrival: true }, replace: true }]])
    expect(skippedLanding(entry)).toBeUndefined()
  })

  it('stays put once the reader has moved on, and notes the landing against that entry alone', () => {
    stubEntry('/login', 'skip1')
    const entry = entryNow()
    stubEntry('/levels', 'skip2')
    const { navigate, calls } = fakeNavigate(false)
    landFrom(entry, navigate, '/levels/eidos-7#comments', { sbArrival: true })
    expect(calls).toEqual([])
    expect(skippedLanding(entry)).toEqual({ to: '/levels/eidos-7#comments', state: { sbArrival: true } })
    expect(skippedLanding({ key: 'skip3', path: '/login' })).toBeUndefined()
    expect(skippedLanding({ key: 'skip1', path: '/register' })).toBeUndefined()
  })
})
