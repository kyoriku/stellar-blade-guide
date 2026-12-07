import { useEffect, useLayoutEffect, useReducer } from 'react'
import type { FormEvent, KeyboardEvent, RefObject } from 'react'
import { parsePath, useLocation, useNavigate } from 'react-router-dom'
import type { SearchResponse } from '../services/api'
import { inPlace, isOpenAddress } from '../utils/openAddress'
import { setTo } from '../utils/setTo'

type Result = SearchResponse['results'][number]

const NO_ROWS: Result[] = []
// How long a list stays put before its first row warms: typing passes lists sooner.
const SETTLED_MS = 600

interface Options {
  query: string
  search: { data?: SearchResponse; isPending: boolean; isError: boolean; error?: unknown }
  /** Whether the search shows; a closed one forgets the arrow keys' row. */
  open: boolean
  /** The box the results scroll in, which keeps the highlighted row in view. */
  scrollerRef: RefObject<HTMLElement | null>
  /** Whether the first row warms once its list has stayed put: the desktop's, not the phone's. */
  warmFirst: boolean
  /** After Enter opens a result: `stay` when it's the page already open, with no card or section to land on. */
  onPick: (stay: boolean) => void
}

/** The search box's keys and highlighted row, shared by the desktop search and the phone menu's. */
export function useSearchCombobox({ query, search, open, scrollerRef, warmFirst, onPick }: Options) {
  const { data, isPending, isError } = search
  const navigate = useNavigate()
  const location = useLocation()
  const term = query.trim()
  // The rows the panel lists: none behind its prompt, skeleton or error.
  const rows = open && term.length >= 2 && !isPending && !isError && data ? data.results : NO_ROWS
  // Where the arrow keys put the highlight, for the query and the list they moved in.
  const [moved, setMoved] = useReducer(setTo<{ query: string; rows: Result[]; index: number } | null>, null)
  if (moved && (moved.query !== query || !open)) setMoved(null)
  const byKey = !!moved && moved.query === query && moved.rows === rows
  // New results show their first row highlighted, so Enter opens what shows highlighted.
  const activeIndex = byKey ? moved.index : rows.length ? 0 : -1

  // The highlighted row stays whole in view, the box scrolling the least it can and never the page.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const row = activeIndex >= 0 ? scroller?.querySelector('[data-active]') : null
    if (!scroller || !row) return
    const top = scroller.getBoundingClientRect().top + scroller.clientTop
    const bottom = top + scroller.clientHeight
    const rect = row.getBoundingClientRect()
    if (rect.top < top) scroller.scrollTop -= top - rect.top
    else if (rect.bottom > bottom) scroller.scrollTop += rect.bottom - bottom
  }, [activeIndex, rows, scrollerRef])

  // Whether this list has stayed put: a new answer with the same rows waits again.
  const key = rows.length ? `${term}\n${rows.length}\n${rows[0].navigation_url}` : ''
  const [settledKey, setSettledKey] = useReducer(setTo<string>, '')
  if (!key && settledKey) setSettledKey('')
  useEffect(() => {
    if (!key) return
    const id = setTimeout(() => setSettledKey(key), SETTLED_MS)
    return () => clearTimeout(id)
  }, [key])
  const settled = !!key && settledKey === key

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const index = e.key === 'ArrowDown' ? Math.min(activeIndex + 1, rows.length - 1) : Math.max(activeIndex - 1, -1)
      setMoved({ query, rows, index })
    }
    // A plain Enter submits the form (onSubmit). Its keydown is never prevented, or no submit follows.
  }

  // A plain Enter opens the highlighted row through the form: each engine submits only for an Enter
  // no input method is using, and Android's Go submits even with its word still composing.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const row = rows[activeIndex]
    if (!row) return
    const url = row.navigation_url
    // The address already open replaces its entry, so Back still leaves the page.
    const open = isOpenAddress(url, location)
    void navigate(open ? inPlace(url) : url, { replace: open })
    onPick(open && !parsePath(url).hash)
  }

  return {
    activeIndex,
    // What warms the highlighted row: the arrow keys' rest, or (desktop) its list having stayed put.
    warmBy: byKey ? (activeIndex >= 0 ? 'key' as const : null) : warmFirst && settled ? 'list' as const : null,
    inputProps: {
      // Android shows its Search key, never Next; no browser offers earlier searches or
      // predictions; game names aren't corrected or underlined.
      enterKeyHint: 'search',
      autoComplete: 'off',
      autoCorrect: 'off',
      spellCheck: false,
      onKeyDown,
    } as const,
    formProps: { onSubmit },
  }
}
