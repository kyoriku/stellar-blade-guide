// Which page of the admin list the address names, and which search its history entry keeps.
// The page is in the address, so a reload, Back and a shared link come back to it; the server
// answers one past the last with the last, and the page then puts that one in the address. The
// search is never in the address, which would put a typed email address in URLs and request logs:
// it lives in the entry's state, under React Router's `usr`, so Back, Forward and a reload put it
// back. An entry with no record shows every account.

import { writeEntryState, type HistoryLike } from './historyEntry'

// The highest page the server takes (int4); any page past the last comes back as the last.
const HIGHEST_PAGE = 2 ** 31 - 1

/** The page `?page=N` names: N written as digits alone, from 1. Anything else is page 1. */
export function parseAdminPage(search: string): number {
  const value = new URLSearchParams(search).get('page')
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return 1
  return Math.min(Number(value), HIGHEST_PAGE)
}

/** The address's query for a page: none for the first. */
export function adminSearchFor(page: number): string {
  return page > 1 ? `?page=${page}` : ''
}

const KEY = 'sbAdmin'

type Obj = Record<string, unknown>
const isObject = (value: unknown): value is Obj => typeof value === 'object' && value !== null

/** The search `state` (a location's state, or an entry's `usr`) holds for the page at `path`, or none. */
export function readAdminSearch(state: unknown, path: string): string {
  const record = isObject(state) ? state[KEY] : undefined
  if (!isObject(record) || record.v !== 1 || record.path !== path || typeof record.q !== 'string') return ''
  return record.q
}

/** `usr` with the search for `path` in place of any it held (no record for none), or null when nothing is left. */
export function withAdminSearch(usr: unknown, path: string, q: string): Obj | null {
  const rest = isObject(usr) ? Object.fromEntries(Object.entries(usr).filter(([k]) => k !== KEY)) : {}
  const next = q ? { ...rest, [KEY]: { v: 1, path, q } } : rest
  return Object.keys(next).length > 0 ? next : null
}

/**
 * Writes the search into the browser's current entry, keeping the rest of its state. Skips when
 * the browser has moved on from `entry` or the entry holds the search already (Safari caps history
 * calls, the router's included). Never throws.
 */
export function rememberAdminSearch(
  history: HistoryLike,
  entry: { key: string; pathname: string },
  browserPath: string,
  q: string,
): void {
  try {
    const state = isObject(history.state) ? history.state : null
    const key = typeof state?.key === 'string' ? state.key : 'default'
    if (key !== entry.key || browserPath !== entry.pathname) return
    if (readAdminSearch(state?.usr, entry.pathname) === q) return
    writeEntryState(history, { ...state, usr: withAdminSearch(state?.usr, entry.pathname, q) })
  } catch {
    // An entry that can't be read is left as it was.
  }
}
