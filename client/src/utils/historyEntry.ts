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
