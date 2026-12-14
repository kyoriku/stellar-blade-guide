import { createPath, resolvePath, type NavigateFunction, type NavigateOptions, type To } from 'react-router-dom'

// React Router's key for the history entry the browser is on: once a navigation starts, the
// new page's, before the router has rendered it. Contents and Back to top rewrite the address
// but keep the entry's state, so they leave it alone.
export function browserEntryKey(): string {
  const key = (window.history.state as { key?: unknown } | null)?.key
  return typeof key === 'string' ? key : 'default'
}

// Rewrites the address and keeps the entry's state. Never throws: past its history-call limit
// (Safari's is 100 calls in 10 s) a browser refuses the call, and the address stays as it was.
export function replaceAddress(url: string): void {
  try {
    window.history.replaceState(window.history.state, '', url)
  } catch {
    // Refused: the scroll that came with it stands.
  }
}

// Writes `state` into the browser's current entry, keeping its address. Never throws: past its
// history-call limit a browser refuses the call, and the entry stays as it was.
export function writeEntryState(history: { replaceState(data: unknown, unused: string): void }, state: unknown): void {
  try {
    history.replaceState(state, '')
  } catch {
    // Refused: the entry keeps what it held.
  }
}

// The id startEntry gives an entry React Router leaves without a key: a visit's first entry, or a
// typed #fragment at its next load.
export const ENTRY_ID = 'sbEntry'

export type HistoryLike = Pick<History, 'state' | 'replaceState'>

// What the scroll memory names an entry with no id by (entryKey in utils/scrollMemory.ts): the
// Navigation API's key, which a reload keeps, else the address. Stamped as the id, a typed
// #fragment keeps its name through a reload. Only a reload or a Back or Forward takes the address,
// since a new visit to it is another entry, which must never find an older visit's place.
function entryIdNow(url: string | null): string {
  try {
    const key = (window as { navigation?: { currentEntry?: { key?: string } | null } }).navigation?.currentEntry?.key
    if (key) return key
    const type = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type
    if (type === 'reload' || type === 'back_forward') {
      const address = url === null ? window.location : new URL(url, window.location.href)
      return address.pathname + address.hash
    }
  } catch {
    // A new id below.
  }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

/**
 * Before the router starts: an entry with no index gets one and an id, in the one write React
 * Router would make itself (it writes idx 0 only when the entry has none), and `url`, when
 * given, becomes the address in the same call.
 */
export function startEntry(url: string | null, history: HistoryLike = window.history, id = entryIdNow(url)): void {
  try {
    const state: unknown = history.state
    const fields = typeof state === 'object' && state !== null ? state as Record<string, unknown> : null
    const stamp = fields?.idx == null
    if (!stamp && url === null) return
    const next = stamp ? { ...fields, idx: 0, [ENTRY_ID]: id } : state
    if (url === null) history.replaceState(next, '')
    else history.replaceState(next, '', url)
  } catch {
    // Refused: React Router writes the index itself, and RootLayout's redirect tries the address again.
  }
}

// What a refused router replace does instead: 'load' takes the address by a load that replaces the
// entry, as React Router's own push falls back to one; 'stay' leaves the page as it is, for a
// tidy-up nothing depends on.
export type IfRefused = 'load' | 'stay'

/**
 * React Router's replace, which lets a browser's refusal through where its push catches one (Safari
 * refuses a history call past 100 in 10 s). Refused, it loads the address on this site, as the
 * router resolves it, so an address stored for later can never leave the site; a load of the page
 * already open, with no #fragment to land on, would only reload it, so that stays.
 */
export function replaceRoute(
  navigate: NavigateFunction,
  to: To,
  options: Omit<NavigateOptions, 'replace'> = {},
  ifRefused: IfRefused = 'load',
): void {
  try {
    void navigate(to, { ...options, replace: true })
  } catch (error) {
    // State the browser can't copy is the caller's mistake, which a load would hide.
    if (error instanceof DOMException && error.name === 'DataCloneError') throw error
    if (ifRefused === 'stay') return
    try {
      const path = resolvePath(to, window.location.pathname)
      const url = new URL(window.location.origin + createPath(path))
      if (url.origin !== window.location.origin) return
      const here = new URL(window.location.href)
      here.hash = ''
      if (!url.hash && url.href === here.href) return
      window.location.replace(url.href)
    } catch {
      // Nothing left to try: the page stays.
    }
  }
}

// The entry's own state (React Router's usr), which a page's rewrites of its own address keep.
export function entryState(): unknown {
  const state: unknown = window.history.state
  return state !== null && typeof state === 'object' && 'usr' in state ? state.usr : undefined
}

// The entry the browser is on: React Router's key for it and the page's path.
export interface EntryMark {
  key: string
  path: string
}

export function entryNow(): EntryMark {
  return { key: browserEntryKey(), path: window.location.pathname }
}

// Whether the browser still shows the page `entry` was on, in whichever entry: a link to the page
// itself replaces the entry, and Back and Forward come back to it.
export function stillOn(entry: EntryMark): boolean {
  return window.location.pathname === entry.path
}

// Landings skipped while the reader was elsewhere, by entry, for the page load.
const skipped = new Map<string, { to: To; state?: unknown }>()
const entryName = (entry: EntryMark) => `${entry.key} ${entry.path}`

/**
 * A landing that waits on an answer (a sign-in, a sign-out, an account deleted): made only while
 * the browser still shows the page it was asked from, so a reader who has moved on stays where
 * they are. Skipped, it is noted against that entry, so a return to it goes on there
 * (skippedLanding) rather than showing the sign-in page again.
 */
export function landFrom(entry: EntryMark, navigate: NavigateFunction, to: To, state?: unknown): void {
  if (stillOn(entry)) replaceRoute(navigate, to, { state })
  else skipped.set(entryName(entry), { to, state })
}

// The landing skipped from `entry`, if one was.
export function skippedLanding(entry: EntryMark): { to: To; state?: unknown } | undefined {
  return skipped.get(entryName(entry))
}
