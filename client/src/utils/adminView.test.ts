import { describe, it, expect } from 'vitest'
import { adminSearchFor, parseAdminPage, readAdminSearch, rememberAdminSearch, withAdminSearch } from './adminView'

describe('parseAdminPage', () => {
  it('reads a page written as digits alone', () => {
    expect(parseAdminPage('?page=2')).toBe(2)
    expect(parseAdminPage('?page=1')).toBe(1)
    expect(parseAdminPage('?page=40')).toBe(40)
    expect(parseAdminPage('?x=1&page=3')).toBe(3)
  })

  it('reads anything else as the first page', () => {
    for (const search of ['', '?', '?page', '?page=', '?page=abc', '?page=0', '?page=-2', '?page=02', '?page=2.0',
      '?page=1e3', '?page=%202', '?page=2%20', '?page=+2', '?page=0x10', '?page=٣', '?Page=2']) {
      expect(parseAdminPage(search), search).toBe(1)
    }
  })

  it('reads the first page given twice', () => {
    expect(parseAdminPage('?page=3&page=5')).toBe(3)
  })

  it('reads a page past the highest the server takes as the highest, which the server answers with the last', () => {
    expect(parseAdminPage('?page=2147483647')).toBe(2147483647)
    expect(parseAdminPage('?page=2147483648')).toBe(2147483647)
    expect(parseAdminPage('?page=99999999999999999999999')).toBe(2147483647)
  })
})

describe('adminSearchFor', () => {
  it('writes no query for the first page', () => {
    expect(adminSearchFor(1)).toBe('')
  })

  it('writes the page for any other, which reads back as itself', () => {
    for (const page of [2, 3, 50, 2147483647]) {
      expect(adminSearchFor(page)).toBe(`?page=${page}`)
      expect(parseAdminPage(adminSearchFor(page))).toBe(page)
    }
  })
})

const PATH = '/admin'
const record = (q: string, path = PATH) => ({ v: 1, path, q })

function fakeHistory(state: unknown, opts: { throws?: boolean } = {}) {
  const history = {
    state,
    calls: 0,
    replaceState(data: unknown) {
      history.calls += 1
      if (opts.throws) throw new DOMException('refused', 'SecurityError')
      history.state = data
    },
  }
  return history
}

describe('readAdminSearch', () => {
  it("reads the search kept for the page's own path", () => {
    expect(readAdminSearch({ sbAdmin: record('kyo') }, PATH)).toBe('kyo')
    expect(readAdminSearch({ from: '/login', sbAdmin: record('jo@example.com') }, PATH)).toBe('jo@example.com')
  })

  it('reads nothing from no record, another path, another version or another shape', () => {
    for (const state of [undefined, null, 'kyo', 5, {}, { sbAdmin: null }, { sbAdmin: 'kyo' }, { sbAdmin: record('kyo', '/admin/') },
      { sbAdmin: { ...record('kyo'), v: 2 } }, { sbAdmin: { v: 1, path: PATH } }, { sbAdmin: { ...record('kyo'), q: 5 } },
      { sbAdmin: { ...record('kyo'), q: null } }, { sbFilters: { v: 1, path: PATH, q: 'kyo' } }]) {
      expect(readAdminSearch(state, PATH), JSON.stringify(state)).toBe('')
    }
  })
})

describe('withAdminSearch', () => {
  it('puts the search in place of any kept, keeping the rest', () => {
    expect(withAdminSearch({ from: '/login', sbAdmin: record('old') }, PATH, 'new')).toEqual({ from: '/login', sbAdmin: record('new') })
    expect(withAdminSearch(null, PATH, 'kyo')).toEqual({ sbAdmin: record('kyo') })
  })

  it('takes the record away for no search, and gives null when nothing else is left', () => {
    expect(withAdminSearch({ from: '/login', sbAdmin: record('kyo') }, PATH, '')).toEqual({ from: '/login' })
    expect(withAdminSearch({ sbAdmin: record('kyo') }, PATH, '')).toBeNull()
    expect(withAdminSearch(undefined, PATH, '')).toBeNull()
  })
})

describe('rememberAdminSearch', () => {
  const entry = { key: 'k1', pathname: PATH }

  it("writes the search into the entry's usr, keeping the rest of its state", () => {
    const history = fakeHistory({ key: 'k1', idx: 3, usr: { from: '/login' } })
    rememberAdminSearch(history, entry, PATH, 'kyo')
    expect(history.state).toEqual({ key: 'k1', idx: 3, usr: { from: '/login', sbAdmin: record('kyo') } })
  })

  it('takes the record away for no search, and leaves usr null when nothing else is in it', () => {
    const history = fakeHistory({ key: 'k1', idx: 3, usr: { from: '/login', sbAdmin: record('kyo') } })
    rememberAdminSearch(history, entry, PATH, '')
    expect(history.state).toEqual({ key: 'k1', idx: 3, usr: { from: '/login' } })

    const bare = fakeHistory({ key: 'k1', idx: 3, usr: { sbAdmin: record('kyo') } })
    rememberAdminSearch(bare, entry, PATH, '')
    expect(bare.state).toEqual({ key: 'k1', idx: 3, usr: null })
  })

  it('makes no history call when the entry already holds the search', () => {
    const same = fakeHistory({ key: 'k1', idx: 3, usr: { sbAdmin: record('kyo') } })
    rememberAdminSearch(same, entry, PATH, 'kyo')
    const none = fakeHistory({ key: 'k1', idx: 3, usr: null })
    rememberAdminSearch(none, entry, PATH, '')
    expect([same.calls, none.calls]).toEqual([0, 0])
  })

  it('leaves the entry alone once the browser has moved on from the one rendered', () => {
    const otherEntry = fakeHistory({ key: 'k2', idx: 4, usr: null })
    rememberAdminSearch(otherEntry, entry, PATH, 'kyo')
    const otherPage = fakeHistory({ key: 'k1', idx: 3, usr: null })
    rememberAdminSearch(otherPage, entry, '/settings', 'kyo')
    expect([otherEntry.calls, otherPage.calls]).toEqual([0, 0])
  })

  it("writes to an entry with no key of its own, as the one a visit starts on", () => {
    const first = fakeHistory({ idx: 0, sbEntry: 'e1' })
    rememberAdminSearch(first, { key: 'default', pathname: PATH }, PATH, 'kyo')
    expect(first.state).toEqual({ idx: 0, sbEntry: 'e1', usr: { sbAdmin: record('kyo') } })
  })

  it('never throws when the browser refuses the call', () => {
    const history = fakeHistory({ key: 'k1', idx: 3, usr: null }, { throws: true })
    expect(() => rememberAdminSearch(history, entry, PATH, 'kyo')).not.toThrow()
    expect(history.calls).toBe(1)
  })
})
