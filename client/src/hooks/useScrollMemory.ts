import { useId, useLayoutEffect } from 'react'
import { NavigationType, useLocation, useNavigationType, type Location } from 'react-router-dom'
import { readSessionItem, writeSessionItem } from '../utils/storage'
import {
  entryKey, placeFor, readPlaces, storedPlaces, withPlace, SCROLL_KEY, type Anchor, type Place, type Places,
} from '../utils/scrollMemory'

// Keeps each history entry's place in the tab's session storage, and in memory for the page load
// (all there is when storage is refused). Saving makes no history call. The place counts only
// while the page is visible, its content is on screen, no scroll lock is on and nothing has
// crashed; it is written when scrolling pauses, at once at the top, on a link click, after the
// app's own jumps, on Back or Forward, when the next navigation commits, and when the page is
// hidden or left. The state lives at module scope, out of React, beside the one RootLayout that
// runs it.

// How long scrolling must pause before the place is written.
const SAVE_PAUSE_MS = 300
// After a Back or Forward (and the first load, React Router's initial POP), the browser's own
// restore can land in steps (Firefox's same-document restore does), so nothing counts until it
// has settled.
const QUIET_MS = 300
// The elements a place can name: every jump target carries scroll-anchor, and comments their id.
const ANCHORS = '.scroll-anchor[id], [id^="comment-"]'
// Below the navbar, where the scroll-spy's band starts.
const BAND = 80

interface Entry {
  key: string
  path: string
  location: Location
}

type At = { y: number; a: Anchor | null }

// The entry whose page is on screen: during a navigation still rendering, the browser is
// already on the next one, so places are never filed under the browser's entry.
let onScreen: Entry | null = null
// The reader's place on it, from the last scroll that counted; null until one has.
let place: At | null = null
let dirty = false
let timer: number | undefined
let quietUntil = 0
// A Back or Forward whose page wasn't ready in its own commit: quiet until it is, and settled.
let waitsForReady = false
let crashedFor: Location | null = null
// Each mounted page's word on whether its content is on screen (usePageReady).
const claims = new Map<string, boolean>()
// Every place saved this page load, whatever storage did with it.
let memory: Places = {}

// It sits outside the page's error boundary, so nothing here may throw: a throw would send every
// navigation to the root error page.
function safely(fn: () => void): void {
  try {
    fn()
  } catch {
    // Dropped: the place is simply not kept.
  }
}

function isReady(): boolean {
  for (const ready of claims.values()) if (!ready) return false
  return true
}

// The menu drawer, the dialogs and the image viewer hide the body's overflow.
function locked(): boolean {
  return getComputedStyle(document.body).overflowY === 'hidden'
}

function counts(): boolean {
  return onScreen !== null && document.visibilityState === 'visible' && crashedFor !== onScreen.location
    && !waitsForReady && isReady() && performance.now() >= quietUntil
}

// The anchor nearest the top of the screen, below the navbar.
function anchorHere(): Anchor | null {
  let found: Anchor | null = null
  let nearest = Infinity
  for (const el of document.querySelectorAll<HTMLElement>(ANCHORS)) {
    const { top, bottom, height } = el.getBoundingClientRect()
    if (height === 0 || bottom <= BAND || top >= window.innerHeight) continue
    const distance = Math.abs(top - BAND)
    if (distance < nearest) {
      found = { id: el.id, dy: Math.round(top) }
      nearest = distance
    }
  }
  return found
}

function stored(): Places {
  return readPlaces(readSessionItem(SCROLL_KEY))
}

function store(entry: Entry, at: At): void {
  const record: Place = { p: entry.path, y: at.y, t: Date.now() }
  if (at.a) record.a = at.a
  memory = withPlace(memory, entry.key, record)
  // A write storage refuses is dropped: the reader's setting stands, and memory carries on.
  writeSessionItem(SCROLL_KEY, storedPlaces(withPlace(stored(), entry.key, record)))
}

// The place saved for an entry: this page load's, else storage's.
function savedAt(entry: Entry): At | null {
  const saved = placeFor(memory, entry.key, entry.path) ?? placeFor(stored(), entry.key, entry.path)
  return saved ? { y: saved.y, a: saved.a ?? null } : null
}

function forget(key: string): void {
  const drop = (places: Places) => Object.fromEntries(Object.entries(places).filter(([k]) => k !== key))
  memory = drop(memory)
  const kept = stored()
  if (Object.hasOwn(kept, key)) writeSessionItem(SCROLL_KEY, storedPlaces(drop(kept)))
}

// Writes the place not yet written. `fresh` says the page on screen is still the entry's, so the
// anchor can be read from it; never at a navigation's commit, when the next page is in.
function flush(fresh: boolean): void {
  window.clearTimeout(timer)
  timer = undefined
  if (!onScreen || !place || !dirty) return
  if (fresh && place.y > 0 && !place.a && !locked() && window.scrollY === place.y) place.a = anchorHere()
  dirty = false
  store(onScreen, place)
}

function noteScroll(): void {
  if (!counts() || locked()) return
  // Pulled past the top, iOS reports a negative offset: that is the top.
  place = { y: Math.max(0, window.scrollY), a: null }
  dirty = true
  // At the top at once, so a pull to refresh comes back to the top.
  if (place.y === 0) {
    flush(false)
    return
  }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => safely(() => flush(true)), SAVE_PAUSE_MS)
}

// A link the reader follows: its place now, before the router or the browser acts.
function noteClick(e: MouseEvent): void {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const link = e.target instanceof Element ? e.target.closest('a[href]') : null
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return
  if ((link.target && link.target !== '_self') || link.getAttribute('href') === '#') return
  flush(true)
}

// The navigation's commit, after the page's own effects: the leaving entry's last place is
// written, and the entry now on screen has none until a scroll counts.
function arrive(location: Location, type: NavigationType): void {
  if (onScreen?.location === location) return
  const leaving = onScreen
  // A replace on the page already open (a search pick of the page itself) keeps the reader where
  // they are, under the entry's new key: the place that counted, else the one saved.
  const kept = type === NavigationType.Replace && leaving?.path === location.pathname ? place ?? savedAt(leaving) : null
  flush(false)
  const navigation = (window as { navigation?: { currentEntry?: { key?: string } | null } }).navigation
  const key = entryKey(location.key, window.history.state, navigation?.currentEntry?.key ?? null, location.pathname, location.hash)
  onScreen = { key, path: location.pathname, location }
  place = null
  dirty = false
  if (kept && leaving && leaving.key !== key) {
    // The replaced entry is gone, and its place with it.
    forget(leaving.key)
    place = kept
    dirty = true
    flush(false)
  }
  quietUntil = type === NavigationType.Pop ? performance.now() + QUIET_MS : 0
  waitsForReady = type === NavigationType.Pop && !isReady()
}

function readyChanged(): void {
  if (!waitsForReady || !isReady()) return
  waitsForReady = false
  quietUntil = performance.now() + QUIET_MS
}

/** After the app's own jump (a Contents entry, a hash landing): its place is written as it lands. */
export function noteJump(): void {
  // The jump's scroll event comes first in the next frame.
  requestAnimationFrame(() => safely(() => {
    if (dirty) flush(true)
  }))
}

/** From the page's error boundary: nothing counts until the next navigation. */
export function markCrashed(location: Location): void {
  crashedFor = location
}

/**
 * A page with a loading state says whether its content is on screen; a page that never calls
 * this counts as ready from its first commit. Nothing counts while any mounted page says no.
 */
export function usePageReady(ready: boolean): void {
  const id = useId()
  useLayoutEffect(() => {
    claims.set(id, ready)
    readyChanged()
  }, [id, ready])
  useLayoutEffect(() => () => {
    claims.delete(id)
    // Checked once the commit is done: StrictMode's re-run puts the claim straight back.
    queueMicrotask(() => safely(readyChanged))
  }, [id])
}

/** RootLayout's: runs after the page's effects, as a parent's do. */
export function useScrollMemory(): void {
  const location = useLocation()
  const navigationType = useNavigationType()

  useLayoutEffect(() => safely(() => arrive(location, navigationType)), [location, navigationType])

  useLayoutEffect(() => {
    const onScroll = () => safely(noteScroll)
    const onClick = (e: MouseEvent) => safely(() => noteClick(e))
    const onLeave = () => safely(() => flush(true))
    const onVisibility = () => safely(() => {
      if (document.visibilityState === 'hidden') flush(true)
    })
    window.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('click', onClick, true)
    // Back or Forward, before React Router commits the next page: the leaving page is still in,
    // and the browser hasn't restored the next entry's offset yet. Capture runs before the router's
    // own listener on the window.
    window.addEventListener('popstate', onLeave, true)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onLeave)
    return () => {
      window.removeEventListener('scroll', onScroll)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('popstate', onLeave, true)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onLeave)
    }
  }, [])
}
