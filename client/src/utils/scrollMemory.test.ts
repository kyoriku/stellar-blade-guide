import { describe, it, expect } from 'vitest'
import { entryKey, placeFor, readPlaces, storedPlaces, withPlace, writePlaces, MAX_PLACES, MAX_STORED_LENGTH, SCROLL_KEY, type Place, type Places } from './scrollMemory'

const place = (y: number, t: number, p = '/levels/eidos-7'): Place => ({ p, y, t })

describe('reading what session storage holds', () => {
  it('reads back what it wrote, anchors included', () => {
    const places: Places = {
      'r:abc': { p: '/levels/xion', y: 1234.5, a: { id: 'collectible-12', dy: -40 }, t: 1 },
      's:first': place(0, 2),
    }
    expect(readPlaces(writePlaces(places))).toEqual(places)
  })

  it('reads nothing from nothing, a broken value, another version or another shape', () => {
    expect(readPlaces(null)).toEqual({})
    expect(readPlaces('{')).toEqual({})
    expect(readPlaces('null')).toEqual({})
    expect(readPlaces('[]')).toEqual({})
    expect(readPlaces(JSON.stringify({ v: 2, entries: { k: place(10, 1) } }))).toEqual({})
    expect(readPlaces(JSON.stringify({ v: 1, entries: [place(10, 1)] }))).toEqual({})
    expect(readPlaces(JSON.stringify({ v: 1 }))).toEqual({})
  })

  it("drops each place it can't trust and keeps the rest", () => {
    const raw = JSON.stringify({
      v: 1,
      entries: {
        good: place(10, 1),
        noPath: { y: 10, t: 1 },
        textY: { p: '/a', y: '10', t: 1 },
        negative: { p: '/a', y: -1, t: 1 },
        huge: { p: '/a', y: 10_000_001, t: 1 },
        noTime: { p: '/a', y: 10 },
        notAnObject: 5,
      },
    })
    expect(readPlaces(raw)).toEqual({ good: place(10, 1) })
  })

  it("keeps a place whose anchor it can't trust, without the anchor", () => {
    const raw = JSON.stringify({
      v: 1,
      entries: {
        noId: { ...place(10, 1), a: { dy: 4 } },
        emptyId: { ...place(10, 1), a: { id: '', dy: 4 } },
        textDy: { ...place(10, 1), a: { id: 'x', dy: '4' } },
      },
    })
    expect(readPlaces(raw)).toEqual({ noId: place(10, 1), emptyId: place(10, 1), textDy: place(10, 1) })
  })
})

describe('saving a place', () => {
  it("sets the entry's place, replacing the one before", () => {
    const before: Places = { k: place(10, 1), other: place(20, 2) }
    expect(withPlace(before, 'k', place(30, 3))).toEqual({ k: place(30, 3), other: place(20, 2) })
  })

  it('keeps a place saved again, and lets the oldest go', () => {
    let places: Places = {}
    for (let i = 0; i < MAX_PLACES; i++) places = withPlace(places, `e${i}`, place(i, 1000 + i))
    // e0 keeps its first spot among the keys, but is now the newest.
    places = withPlace(places, 'e0', place(99, 5000))
    places = withPlace(places, 'late', place(1, 5001))
    expect(places.e0?.y).toBe(99)
    expect(places.e1).toBeUndefined()
    expect(places.late).toBeDefined()
  })

  it('stamps a place newest even after the device clock moved back', () => {
    let places: Places = {}
    for (let i = 0; i < MAX_PLACES; i++) places = withPlace(places, `e${i}`, place(i, 1_000_000 + i))
    places = withPlace(places, 'afterTheClockMoved', place(7, 5))
    expect(places.afterTheClockMoved?.y).toBe(7)
    expect(places.afterTheClockMoved.t).toBeGreaterThan(1_000_000 + MAX_PLACES - 1)
    expect(Object.keys(places)).toHaveLength(MAX_PLACES)
  })

  it('keeps the most recently saved, up to the cap', () => {
    let places: Places = {}
    for (let i = 0; i < MAX_PLACES + 5; i++) places = withPlace(places, `e${i}`, place(i, 1000 + i))
    expect(Object.keys(places)).toHaveLength(MAX_PLACES)
    expect(places.e4).toBeUndefined()
    expect(places.e5).toEqual(place(5, 1005))
    expect(places[`e${MAX_PLACES + 4}`]).toEqual(place(MAX_PLACES + 4, 1000 + MAX_PLACES + 4))
  })

  it('caps by time saved, not by the order of the keys', () => {
    let places: Places = {}
    for (let i = 0; i < MAX_PLACES; i++) places = withPlace(places, String(i), place(i, 2000 + i))
    // A key that reads as a number sorts first in an object: still the oldest that goes.
    places = withPlace(places, 'late', place(1, 9999))
    expect(places['0']).toBeUndefined()
    expect(places['1']).toBeDefined()
    expect(places.late).toEqual(place(1, 9999))
  })
})

describe('what session storage keeps', () => {
  const walk = (n: number): Places => {
    let places: Places = {}
    for (let i = 0; i < n; i++) {
      places = withPlace(places, `r:k${i}`, { p: `/walkthroughs/main-story/a-long-walkthrough-${i}`, y: 1000 + i, a: { id: `a-section-title-${i}`, dy: 97 }, t: 1000 + i })
    }
    return places
  }

  it('keeps the most recent places that fit in the limit', () => {
    const raw = storedPlaces(walk(MAX_PLACES))
    expect(SCROLL_KEY.length + raw.length).toBeLessThanOrEqual(MAX_STORED_LENGTH)
    const kept = readPlaces(raw)
    const keys = Object.keys(kept)
    expect(keys.length).toBeGreaterThan(5)
    expect(keys.length).toBeLessThan(MAX_PLACES)
    // The newest are kept, and nothing older than a place that was let go.
    const oldestKept = Math.min(...Object.values(kept).map(p => p.t))
    expect(Object.values(walk(MAX_PLACES)).filter(p => p.t >= oldestKept)).toHaveLength(keys.length)
    expect(kept[`r:k${MAX_PLACES - 1}`]).toBeDefined()
  })

  it('keeps everything that fits', () => {
    expect(readPlaces(storedPlaces(walk(3)))).toEqual(walk(3))
  })

  it('keeps the newest place even when it alone is over the limit', () => {
    const big: Places = { 'r:big': { p: `/${'x'.repeat(MAX_STORED_LENGTH)}`, y: 5, t: 9 }, 'r:old': place(1, 1) }
    expect(Object.keys(readPlaces(storedPlaces(big)))).toEqual(['r:big'])
  })
})

describe('the place for an entry', () => {
  const places: Places = { k: place(10, 1, '/levels/xion') }

  it('is there only for the same path', () => {
    expect(placeFor(places, 'k', '/levels/xion')).toEqual(place(10, 1, '/levels/xion'))
    expect(placeFor(places, 'k', '/levels/eidos-7')).toBeNull()
    expect(placeFor(places, 'missing', '/levels/xion')).toBeNull()
  })

  it('finds nothing under a built-in name', () => {
    expect(placeFor(places, 'constructor', '/levels/xion')).toBeNull()
    expect(placeFor(places, '__proto__', '/levels/xion')).toBeNull()
    expect(placeFor(places, 'toString', '/levels/xion')).toBeNull()
  })
})

describe('naming a history entry', () => {
  it("uses React Router's key for an entry it made", () => {
    expect(entryKey('k3j2x9', { key: 'k3j2x9', idx: 4, sbEntry: 'old' }, 'nav-1', '/a', '#b')).toBe('r:k3j2x9')
  })

  it("uses the id startEntry gave a visit's first entry", () => {
    expect(entryKey('default', { idx: 0, sbEntry: 'f1rst' }, 'nav-1', '/a', '')).toBe('e:f1rst')
  })

  it("uses the Navigation API's key for an entry with no id (a typed fragment)", () => {
    expect(entryKey('default', null, 'nav-1', '/a', '#b')).toBe('e:nav-1')
    expect(entryKey('default', { idx: 0 }, 'nav-1', '/a', '')).toBe('e:nav-1')
    expect(entryKey('default', { idx: 0, sbEntry: '' }, 'nav-1', '/a', '')).toBe('e:nav-1')
    expect(entryKey('default', { idx: 0, sbEntry: 7 }, 'nav-1', '/a', '')).toBe('e:nav-1')
  })

  it('names a typed fragment the same before and after a reload stamps it with that key', () => {
    expect(entryKey('default', { idx: 0, sbEntry: 'nav-1' }, 'nav-1', '/a', '#b')).toBe(entryKey('default', null, 'nav-1', '/a', '#b'))
  })

  it('falls back to the address with no Navigation API key, which startEntry stamps there too', () => {
    expect(entryKey('default', null, null, '/levels/eidos-7', '#parking-tower')).toBe('e:/levels/eidos-7#parking-tower')
    expect(entryKey('default', 'text', '', '/levels/eidos-7', '')).toBe('e:/levels/eidos-7')
    expect(entryKey('default', { idx: 0, sbEntry: '/levels/eidos-7#parking-tower' }, null, '/levels/eidos-7', '#parking-tower'))
      .toBe(entryKey('default', null, null, '/levels/eidos-7', '#parking-tower'))
  })
})
