import { useEffect, useId, useLayoutEffect, useReducer } from 'react'
import type { FormEvent, KeyboardEvent, RefObject } from 'react'
import { parsePath, useLocation, useNavigate } from 'react-router-dom'
import type { SearchResponse } from '../services/api'
import { errorMessage } from '../services/api'
import { inPlace, isOpenAddress } from '../utils/openAddress'
import { setTo } from '../utils/setTo'

type Result = SearchResponse['results'][number]

/** What a failed search says, in the panel and read out. */
export const SEARCH_UNAVAILABLE = 'Search is unavailable. Try again later.'
/** The id of result i's option in the listbox with this id. */
export const optionId = (listboxId: string, i: number) => `${listboxId}-${i}`

const NO_ROWS: Result[] = []
// How long a list stays put before it's read out and its first row warms: typing passes lists sooner.
const SETTLED_MS = 600

interface Options {
  query: string
  search: { data?: SearchResponse; isPending: boolean; isError: boolean; error?: unknown }
  /** Whether the search shows; a closed one forgets the arrow keys' row and says nothing. */
  open: boolean
  /** The box the results scroll in, which keeps the highlighted row in view. */
  scrollerRef: RefObject<HTMLElement | null>
  /** Whether the first row warms once its list has stayed put: the desktop's, not the phone's. */
  warmFirst: boolean
  /** What the count read out adds about the first row, which Enter opens. */
  firstRow: (title: string) => string
  /** After Enter opens a result: `stay` when it's the page already open, with no card or section to land on. */
  onPick: (stay: boolean) => void
}

/**
 * The search box as a combobox over its results, shared by the desktop search and the phone menu's:
 * the keys, the highlighted row, and what a screen reader hears.
 */
export function useSearchCombobox({ query, search, open, scrollerRef, warmFirst, firstRow, onPick }: Options) {
  const { data, isPending, isError, error } = search
  const navigate = useNavigate()
  const location = useLocation()
  const listboxId = useId()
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

  // What a list says once it has stayed put: its count, or why there's none. A list typing passes
  // says nothing.
  const count = !open || term.length < 2 || isPending ? ''
    : isError ? errorMessage(error, SEARCH_UNAVAILABLE)
    : rows.length ? `${rows.length} ${rows.length === 1 ? 'result' : 'results'} found.`
    : `No results for \u201c${term}\u201d`
  // The list it belongs to: a new answer with the same count waits again.
  const key = count && `${term}\n${count}\n${rows[0]?.navigation_url ?? ''}`
  const [settledKey, setSettledKey] = useReducer(setTo<string>, '')
  if (!key && settledKey) setSettledKey('')
  useEffect(() => {
    if (!key) return
    const id = setTimeout(() => setSettledKey(key), SETTLED_MS)
    return () => clearTimeout(id)
  }, [key])
  const settled = !!key && settledKey === key
  // Read out once, naming the row Enter opens. After the arrow keys, the option read out is the one
  // Enter opens.
  const status = !settled || byKey ? '' : rows.length ? `${count} ${firstRow(rows[0].title)}` : count

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // A key an input method is using: Chrome marks it composing, and Safari sends the Enter or
    // Escape that ends a composition after it, as keyCode 229.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const index = e.key === 'ArrowDown' ? Math.min(activeIndex + 1, rows.length - 1) : Math.max(activeIndex - 1, -1)
      setMoved({ query, rows, index })
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) {
      // Prevented, so the form isn't submitted as well. The browser opens a modified click as it
      // chooses (a new tab, a window, a download), so the row's link gets one with the same keys.
      e.preventDefault()
      const link = document.getElementById(optionId(listboxId, activeIndex))
      if (!link) return
      // WebKit drops the keys from a script's click, so with Ctrl, Cmd or Shift the link opens in a
      // new tab there; target is set for this one click.
      const newTab = e.ctrlKey || e.metaKey || e.shiftKey
      if (newTab) link.setAttribute('target', '_blank')
      link.dispatchEvent(new MouseEvent('click', {
        bubbles: true, cancelable: true, view: window, button: 0,
        ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey,
      }))
      if (newTab) link.removeAttribute('target')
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
    warmBy: byKey ? (activeIndex >= 0 ? 'key' as const : null) : warmFirst && settled && rows.length ? 'list' as const : null,
    listboxId,
    status,
    inputProps: {
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-expanded': rows.length > 0,
      'aria-controls': rows.length ? listboxId : undefined,
      // Only the arrow keys move it: the automatic first row is aria-selected, so a new list reads
      // nothing out.
      'aria-activedescendant': byKey && activeIndex >= 0 ? optionId(listboxId, activeIndex) : undefined,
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
