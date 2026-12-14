import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { readFilters, withFilters, writesFilters, type OfferedFilters, type PageFilters } from '../utils/addressFilters'
import { entryState, replaceRoute } from '../utils/historyEntry'

export type FilterChange = Partial<PageFilters> | ((now: PageFilters) => Partial<PageFilters>)

/**
 * The filters a level or type page shows: what its address asks for, of what `offered` lists (while
 * the page loads, what its placeholders may show). `show` writes a change into the address in place,
 * without the #fragment: the address then names the view, not a card, and a replace that kept the
 * hash would land on it again. Once `loaded`, an address that doesn't write the view exactly (an
 * unknown value, one the page lacks, a repeat) is rewritten the same way.
 */
export function useAddressFilters(offered: OfferedFilters, loaded: boolean): [PageFilters, (change: FilterChange) => void] {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const view = readFilters(search, offered)
  const { cycle, subtype, sort } = view

  const offeredNow = useRef(offered)
  useLayoutEffect(() => { offeredNow.current = offered })

  // Builds on the browser's address, read at the press: the router renders a new location in a
  // transition, and a press before that render lands must keep what the last press wrote. Once the
  // browser is on another page, a press on this one writes nothing.
  const show = useCallback((change: FilterChange) => {
    if (window.location.pathname !== pathname) return
    const now = window.location.search
    const current = readFilters(now, offeredNow.current)
    const query = withFilters(now, { ...current, ...(typeof change === 'function' ? change(current) : change) })
    if (query !== now) replaceRoute(navigate, { pathname, search: query }, { state: entryState() }, 'stay')
  }, [navigate, pathname])

  const exact = !loaded || writesFilters(search, view)
  useEffect(() => {
    if (!exact) show({ cycle, subtype, sort })
  }, [exact, show, cycle, subtype, sort])

  return [view, show]
}
