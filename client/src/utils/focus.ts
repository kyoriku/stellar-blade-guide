import { navbar, navbarBottom } from './navbar'

// Whether a click came from a key: Enter or Space gives it no count, while a tap, a mouse click and a
// screen reader's activation count one or more. On iOS a tap never focuses a control, so the phone's
// floating controls and drawers move focus only after a key.
export function pressedByKey(e: { detail: number }): boolean {
  return e.detail === 0
}

// True when focus is on nothing, on the page itself, or in `leaving`, something about to
// go (a control, or a whole row with its controls): moving it then costs no one their
// place. Someone who moved on while a request was out keeps it.
export function focusLeftNowhere(leaving?: Element | null): boolean {
  const active = document.activeElement
  return !active || active === document.body || !!leaving?.contains(active)
}

// Focuses el where the reader can see it after a dialog's close, which may have given focus back to
// it already without a scroll: the browser's own scroll clears the navbar (html's scroll padding), but
// focus() on what already has focus moves nothing, so one with its top behind the bar comes out first.
export function focusBelowNavbar(el: HTMLElement): void {
  if (el.getBoundingClientRect().top < navbarBottom()) el.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  el.focus({ preventScroll: true })
}

// A callback ref for the heading of a success view that replaces a form: the form left
// with focus in it, so focus fell to the page, and the heading takes it. React attaches
// refs after it has removed the form, so by then focus is on the page or wherever someone
// moved it meanwhile.
export function focusIfLeftNowhere(heading: HTMLElement | null): void {
  if (heading && focusLeftNowhere()) heading.focus()
}

// Whether any of el shows on screen below the fixed navbar: what keeps focus without leaving it
// where the reader can't see it. A control in the bar counts from the window's top edge, as
// SearchTrigger's onScreen counts one.
export function showsBelowNavbar(el: Element): boolean {
  const bar = navbar()
  const top = bar && !bar.contains(el) ? bar.getBoundingClientRect().bottom : 0
  const r = el.getBoundingClientRect()
  return r.bottom > top && r.top < window.innerHeight
}

// Where the reader is, in page order: the h1, the headings a link lands on, and comments.
const PLACE_MARKS = 'h1, h2[tabindex="-1"], h3[tabindex="-1"], [id^="comment-"]'

// Chromium and Firefox start the next Tab after the element focus last left, or a hash's target, even
// once focus is gone. Focusing the first mark showing below the navbar and letting go in the same task
// moves that start to where the reader is, and neither names it to a screen reader, since both report
// focus as it stands after the task. Safari clears the start on a blur, so its Tab starts at the top.
export function startTabHere(): void {
  const bar = navbarBottom()
  for (const el of document.querySelectorAll<HTMLElement>(PLACE_MARKS)) {
    const { top, height } = el.getBoundingClientRect()
    if (height === 0 || top < bar || top >= window.innerHeight || el.closest('nav')) continue
    const added = !el.hasAttribute('tabindex')
    if (added) el.tabIndex = -1
    el.focus({ preventScroll: true, focusVisible: false })
    const took = document.activeElement === el
    if (took) el.blur()
    if (added) el.removeAttribute('tabindex')
    if (took) return
  }
}

// Focuses something that takes no focus of its own (a heading, a comment), with a tabindex only
// while it holds focus, so a press on it later still leaves focus on the page.
export function focusInPlace(el: HTMLElement, options?: FocusOptions): void {
  if (el.hasAttribute('tabindex')) {
    el.focus(options)
    return
  }
  el.tabIndex = -1
  const letGo = () => el.removeAttribute('tabindex')
  el.addEventListener('blur', letGo, { once: true })
  el.focus(options)
  if (document.activeElement === el) return
  el.removeEventListener('blur', letGo)
  letGo()
}

// A control out of sight gives up focus, and the next Tab starts where the reader is.
export function giveUpFocus(control: HTMLElement): void {
  control.blur()
  startTabHere()
}
