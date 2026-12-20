import { ENTRY_ID } from './historyEntry'

// Each history entry's place, kept in the tab's session storage (hooks/useScrollMemory.ts):
// the offset, and the element at the top of the screen with its distance from the top.

export const SCROLL_KEY = 'sb_scroll'
// Chromium and Firefox keep 50 history entries per tab.
export const MAX_PLACES = 50
// Firefox leaves a site's whole session storage out of a restored tab once it holds over 2,048
// characters, so what is stored keeps under this, with room for anything else the site stores.
export const MAX_STORED_LENGTH = 1500
const MAX_Y = 10_000_000

export interface Anchor {
  id: string
  dy: number
}

export interface Place {
  /** The entry's path, which a place must match to be used. */
  p: string
  y: number
  a?: Anchor
  /** When it was saved: the cap keeps the most recent. */
  t: number
}

export type Places = Record<string, Place>

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function readPlace(value: unknown): Place | null {
  if (!isObject(value)) return null
  const { p, y, a, t } = value
  if (typeof p !== 'string' || !isFiniteNumber(y) || y < 0 || y > MAX_Y || !isFiniteNumber(t)) return null
  const place: Place = { p, y, t }
  if (isObject(a) && typeof a.id === 'string' && a.id !== '' && isFiniteNumber(a.dy)) place.a = { id: a.id, dy: a.dy }
  return place
}

/** The places in what session storage holds; nothing for a value this code didn't write. */
export function readPlaces(raw: string | null): Places {
  if (raw === null) return {}
  try {
    const stored: unknown = JSON.parse(raw)
    if (!isObject(stored) || stored.v !== 1 || !isObject(stored.entries)) return {}
    const places: Places = {}
    for (const [key, value] of Object.entries(stored.entries)) {
      const place = readPlace(value)
      if (place) places[key] = place
    }
    return places
  } catch {
    return {}
  }
}

export function writePlaces(places: Places): string {
  return JSON.stringify({ v: 1, entries: places })
}

const newestFirst = (places: Places) => Object.entries(places).sort(([, x], [, y]) => y.t - x.t)

/** `places` with `key`'s place set, keeping the MAX_PLACES most recently saved. */
export function withPlace(places: Places, key: string, place: Place): Places {
  // Stamped newest even after the device clock moves back.
  const newest = Math.max(-Infinity, ...Object.values(places).map(p => p.t))
  const stamped = { ...place, t: Math.max(place.t, newest + 1) }
  return Object.fromEntries(newestFirst({ ...places, [key]: stamped }).slice(0, MAX_PLACES))
}

/** What session storage keeps: the most recent places that fit in MAX_STORED_LENGTH, at least one. */
export function storedPlaces(places: Places): string {
  const kept = newestFirst(places)
  let stored = writePlaces(Object.fromEntries(kept))
  while (kept.length > 1 && SCROLL_KEY.length + stored.length > MAX_STORED_LENGTH) {
    kept.pop()
    stored = writePlaces(Object.fromEntries(kept))
  }
  return stored
}

/** The place saved for the entry `key`, when it was saved on `path`. */
export function placeFor(places: Places, key: string, path: string): Place | null {
  if (!Object.hasOwn(places, key)) return null
  const place = places[key]
  return place.p === path ? place : null
}

/**
 * Names a history entry: React Router's key for the entries it makes; for one it leaves without
 * a key (a visit's first entry, a typed #fragment), the id startEntry stamps at the next load, or
 * before then what that id will be: the Navigation API's key. Without the API, a typed #fragment
 * has no name until its next load (null), and no place is kept for it.
 */
export function entryKey(routerKey: string, state: unknown, navigationKey: string | null): string | null {
  if (routerKey !== 'default') return `r:${routerKey}`
  const id = isObject(state) ? state[ENTRY_ID] : undefined
  if (typeof id === 'string' && id !== '') return `e:${id}`
  return navigationKey ? `e:${navigationKey}` : null
}

// What the restore (hooks/useScrollMemory.ts) reads of an input event, as tests build it.
export interface InputLike {
  type: string
  timeStamp: number
  deltaX?: number
  deltaY?: number
  key?: string
  repeat?: boolean
  altKey?: boolean
  metaKey?: boolean
  button?: number
  clientX?: number
  // How far a touch has moved from where it began.
  moved?: number
  // A text field, select or editable element has the key.
  editable?: boolean
  // A button has it, where Space presses instead of scrolling (a link takes only Enter).
  control?: boolean
}

// A tap's finger drifts a little; past this many pixels the touch is a drag.
const TOUCH_SLOP = 10

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/**
 * Whether input cancels a restore still to come: input that can scroll (a wheel, a touch drag,
 * a scroll key outside a field, a press on the scrollbar, the middle button's autoscroll), begun
 * after the navigation started. A tap, Tab or a press on a control such as Try Again doesn't.
 */
export function cancelsRestore(e: InputLike, navigationStart: number, scrollbarX: number): boolean {
  if (e.timeStamp < navigationStart) return false
  switch (e.type) {
    case 'wheel': return (e.deltaY ?? 0) !== 0
    case 'touchmove': return (e.moved ?? Infinity) > TOUCH_SLOP
    case 'keydown': return !e.editable && SCROLL_KEYS.has(e.key ?? '') && !(e.key === ' ' && e.control)
    case 'pointerdown': return e.button === 1 || (e.clientX ?? 0) >= scrollbarX
    default: return false
  }
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn'])
const isHistoryKey = (e: InputLike) =>
  (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) ||
  (e.metaKey && ['[', ']', 'ArrowLeft', 'ArrowRight'].includes(e.key ?? '')) ||
  e.key === 'BrowserBack' || e.key === 'BrowserForward'

/**
 * Whether input ends the guard after a restore: any press, key or touch of the reader's begun
 * after the navigation started, never the one that went Back (the mouse's Back button, a history
 * key chord), a lone modifier, a held key's repeats or a sideways swipe.
 */
export function endsGuard(e: InputLike, navigationStart: number): boolean {
  if (e.timeStamp < navigationStart) return false
  switch (e.type) {
    case 'wheel': return Math.abs(e.deltaY ?? 0) > Math.abs(e.deltaX ?? 0)
    case 'keydown': return !e.repeat && !MODIFIER_KEYS.has(e.key ?? '') && !isHistoryKey(e)
    case 'pointerdown': return e.button !== 3 && e.button !== 4
    case 'touchstart': return true
    default: return false
  }
}

/**
 * The guard's answer to a scroll after a restore landed at `y`: keep it there, put it back after a
 * late move of the browser's (to the top, to the end of a page now shorter than the place, or to
 * one of `browsers`: its own raw offset, or the hash's landing), or stop for any other move
 * (scroll anchoring, a scrollbar drag).
 */
export function guardAction(at: number, y: number, max: number, browsers: readonly number[] = []): 'keep' | 'reapply' | 'stop' {
  const near = (v: number) => Math.abs(at - v) <= 1
  if (near(y)) return 'keep'
  if (at <= 1 || (max < y - 1 && near(max)) || browsers.some(near)) return 'reapply'
  return 'stop'
}
