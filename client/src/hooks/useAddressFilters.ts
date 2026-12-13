import { useCallback, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { readFilters, withFilters, writesFilters, type OfferedFilters, type PageFilters } from '../utils/addressFilters'
import { entryState, replaceRoute } from '../utils/historyEntry'

/**
 * The filters a level or type page shows: what its address asks for, of what `offered` lists (while
 * the page loads, what its placeholders may show). `show` writes a view into the address in place,
 * without the #fragment: the address then names the view, not a card, and a replace that kept the
 * hash would land on it again. Once `loaded`, an address that doesn't write the view exactly (an
 * unknown value, one the page lacks, a repeat) is rewritten the same way.
 */
export function useAddressFilters(offered: OfferedFilters, loaded: boolean): [PageFilters, (next: PageFilters) => void] {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const view = readFilters(search, offered)
  const { cycle, subtype, sort } = view

  const show = useCallback((next: PageFilters) => {
    const query = withFilters(search, next)
    if (query !== search) replaceRoute(navigate, { pathname, search: query }, { state: entryState() }, 'stay')
  }, [navigate, pathname, search])

  const exact = !loaded || writesFilters(search, view)
  useEffect(() => {
    if (!exact) show({ cycle, subtype, sort })
  }, [exact, show, cycle, subtype, sort])

  return [view, show]
}
