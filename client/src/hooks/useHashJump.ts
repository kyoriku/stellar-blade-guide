import { useLayoutEffect, useRef } from 'react'
import { NavigationType, useLocation, useNavigationType, type Location } from 'react-router-dom'
import { hashTarget } from '../utils/hashTarget'
import { focusLeftNowhere } from '../utils/focus'
import { isCommentId } from '../utils/pageAnchors'
import { noteJump, restoredFor } from './useScrollMemory'

// Router state for a page the reader reaches from another site through the app's own navigation:
// the return from a Google or Discord sign-in, which the callback page lands. It lands as a first
// load does, leaving focus alone.
export const ARRIVAL_STATE = { sbArrival: true } as const

const isArrival = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && (state as { sbArrival?: unknown }).sbArrival === true

// The heading a link's target is named by: a card's title, a walkthrough section's, a level or
// type page section's "Level · Location" (a type page's level shows it on its first section), or
// the Comments heading in its header row.
function landedHeading(el: HTMLElement): HTMLElement | null {
  if (el.matches('article, .walkthrough-content')) return el.querySelector<HTMLElement>('h2, h3')
  return el.querySelector<HTMLElement>(
    ':scope > [data-location-heading], :scope > section > [data-location-heading], :scope > [data-comments-heading]',
  )
}

// A link to the address the router now holds, as the link just used is.
function isLinkTo(el: Element | null, location: Location): boolean {
  return el instanceof HTMLAnchorElement && el.origin === window.location.origin
    && el.pathname === location.pathname && el.search === location.search
    && hashTarget(el.hash) === hashTarget(location.hash)
}

// Whether a landing may hand focus to what it landed on, as a fragment link does: after a link or
// search result, when focus is on that link or nowhere. Back, Forward, a typed address and an
// arrival from another site leave focus alone.
export function landingTakesFocus(location: Location, navigationType: NavigationType): boolean {
  return navigationType !== NavigationType.Pop && !isArrival(location.state)
    && (focusLeftNowhere() || isLinkTo(document.activeElement, location))
}

/**
 * Scrolls to what the address's hash names, once per navigation (a link, the same link
 * again, Back or Forward, the first load), in the first commit where `ready` says the page's
 * content is on screen; never again for that navigation, so a refetch or a filter change
 * leaves the reader where they are. `jump` must keep its identity (a module function).
 */
export function useHashJump(ready: boolean, jump: (el: HTMLElement) => void) {
  const location = useLocation()
  const navigationType = useNavigationType()
  // The navigation handled: its location object, since a key can repeat ('default').
  const jumpedFor = useRef<Location | null>(null)

  useLayoutEffect(() => {
    if (!ready || jumpedFor.current === location) return
    jumpedFor.current = location
    // A Back, Forward or reload to an entry with a saved place goes back there instead.
    if (restoredFor(location, navigationType)) return
    const id = hashTarget(location.hash)
    if (id === null) return
    const el = document.getElementById(id)
    if (!el) return
    // A comment lands centred, where its thread centres it, so the thread's own scroll moves nothing.
    if (isCommentId(id)) {
      el.scrollIntoView({ behavior: 'instant', block: 'center' })
      noteJump()
      return
    }
    jump(el)
    noteJump()
    if (landingTakesFocus(location, navigationType)) landedHeading(el)?.focus({ preventScroll: true })
  }, [ready, location, navigationType, jump])
}
