import { afterEach, describe, it, expect, vi } from 'vitest'
import { startEntry, ENTRY_ID, type HistoryLike } from './historyEntry'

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
