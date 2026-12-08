import type { MouseEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { inPlace, isOpenAddress } from '../utils/openAddress'
import { replaceRoute } from '../utils/historyEntry'

// A plain left click on a link to the address already open, as the browser spells it (a tracking
// query, a trailing slash, or an address Contents or Back to top rewrote, which React Router's
// own same-address check misses), replaces the history entry rather than pushing one, so one Back
// still leaves the page, and keeps the reader's place, as the search's pick of the open page does.
// Returns whether it took the click; the caller then decides where focus goes.
export function useOpenPageClick() {
  const location = useLocation()
  const navigate = useNavigate()
  return (e: MouseEvent<HTMLElement>, to: string, state?: unknown): boolean => {
    if (e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return false
    if (!isOpenAddress(to, location)) return false
    e.preventDefault()
    // Refused, the page is already the one asked for.
    replaceRoute(navigate, inPlace(to), { state }, 'stay')
    return true
  }
}
