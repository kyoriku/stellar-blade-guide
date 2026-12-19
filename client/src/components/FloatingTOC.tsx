import { useState, useReducer, useEffect, useLayoutEffect, useCallback, useRef, useId } from 'react'
import { NavigationType, useLocation, useNavigationType } from 'react-router-dom'
import { List, ChevronRight, X } from 'lucide-react'
import { scrollToSection, type TocLink } from '../utils/toc'
import { focusLeftNowhere, giveUpFocus, pressedByKey } from '../utils/focus'
import { inertOutside } from '../utils/inertOutside'
import { scrollIntoBox } from '../utils/scrollIntoBox'
import { browserEntryKey } from '../utils/historyEntry'
import { setTo } from '../utils/setTo'
import { DESKTOP_LAYOUT } from '../constants/layout'
import { useFloatingControl } from '../hooks/useFloatingControl'
import { noteJump } from '../hooks/useScrollMemory'
import TieredTitle from './TieredTitle'

interface FloatingTOCProps {
  links: TocLink[]
  currentLevel?: string
  activeSection?: string
  onNavigate?: (href: string) => void
}

// Scrolling is held by touch-action on the backdrop and the drawer shell (which
// together cover the viewport), not by pinning the body. Pinning put
// position:fixed on the element holding every article and image, which on iOS
// promotes a composited layer as tall as the document — created and destroyed
// on every open and close, in the same frame as a jump. That killed the tab on
// long pages. Nothing here writes scroll position, so opening the drawer cannot
// move the page and there is nothing to restore.
export default function FloatingTOC({ links, currentLevel, activeSection, onNavigate }: FloatingTOCProps) {
  // A reducer, so a close always applies (utils/setTo.ts).
  const [isOpen, setIsOpen] = useReducer(setTo<boolean>, false)
  // False after a navigation, whose close skips the slide; open() turns it back on. Set only
  // with isOpen, whose render applies it.
  const [animates, setAnimates] = useState(true)
  // The history entry the drawer was last opened on, by its key.
  const [openedFor, setOpenedFor] = useState<string | null>(null)

  // Clears the footer's last line of this button — see Footer's pb-20 variant.
  useFloatingControl()

  // Set on a link tap and consumed once the drawer has closed, so the jump runs
  // in that commit rather than in a frame that can interleave with it.
  const pendingJump = useRef<string | null>(null)

  const scrollerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [listScrolls, setListScrolls] = useState(false)

  const buttonRef = useRef<HTMLButtonElement>(null)
  const drawerRef = useRef<HTMLElement>(null)
  // The open drawer is the Contents navigation, named from its heading as the sidebar is.
  const headingId = useId()
  const backdropRef = useRef<HTMLDivElement>(null)
  // Set by a key's close with focus inside the drawer or on nothing, and by noteFocus for a link
  // removed while it held focus: inert, or the removal, would drop that focus to <body>.
  const returnFocus = useRef(false)
  // Focus moves only after a key: a tap's open leaves it where it was and its close moves none (on
  // iOS a tap focuses nothing, and focus left on this fixed button made a pinch zoom likelier to
  // kill the tab on a long page). A link or button a click focused in the drawer gives it up.
  const focusOnOpen = useRef(false)
  const closedByPointer = useRef(false)

  const open = useCallback((byKey: boolean) => {
    focusOnOpen.current = byKey
    setOpenedFor(browserEntryKey())
    setAnimates(true)
    setIsOpen(true)
  }, [])

  const close = useCallback((byKey: boolean) => {
    returnFocus.current = byKey && focusLeftNowhere(drawerRef.current)
    closedByPointer.current = !byKey
    setIsOpen(false)
  }, [])

  // On each drawer link: React runs the cleanup before removing the link, as NotificationBell's
  // markAllRef relies on, so a link the other page's shorter list takes away notes its focus.
  const noteFocus = useCallback((link: HTMLAnchorElement | null) => {
    if (!link) return
    return () => { if (document.activeElement === link) returnFocus.current = true }
  }, [])

  // Closes at once, without the slide, on any navigation, which can bring another page's
  // links (Back or Forward keeps the page mounted). In state, not a ref, as the lightbox's is.
  const location = useLocation()
  const navigationType = useNavigationType()
  const [locationFor, setLocationFor] = useState(location)
  if (location !== locationFor) {
    setLocationFor(location)
    // A drawer opened while the page now committing still rendered stays open, as the Navbar's
    // drawer does. A POP is never late, and two entries can share the key 'default'.
    if (navigationType === NavigationType.Pop || openedFor !== location.key) {
      setAnimates(false)
      setIsOpen(false)
    }
  }

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(true) }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [isOpen, close])

  // Back or Forward closes it too when the router hands back the location it already had: a
  // Back that cancels a page still rendering, as the account menu's popstate listener does.
  useEffect(() => {
    if (!isOpen) return
    const onPop = () => { setAnimates(false); setIsOpen(false) }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [isOpen])

  // While open, everything else is inert, as behind a modal dialog; the backdrop covers the navbar
  // too. Lifted on each route change and taken again if the drawer stays open.
  useLayoutEffect(() => {
    if (!isOpen) return
    return inertOutside([drawerRef.current, backdropRef.current])
  }, [isOpen, location])

  // Opening shows the entry for the section on screen, else the first, scrolling the list the least
  // it can. Opened by a key, that entry takes focus: Enter jumps from there, and Shift+Tab reaches
  // the close button.
  useLayoutEffect(() => {
    if (!isOpen) return
    const scroller = scrollerRef.current
    const entry = scroller?.querySelector<HTMLElement>('a[aria-current="location"]') ?? scroller?.querySelector<HTMLElement>('a[href]')
    if (!scroller || !entry) return
    scrollIntoBox(scroller, entry)
    if (focusOnOpen.current) entry.focus({ preventScroll: true })
  }, [isOpen])

  // The drawer and its backdrop are lg:hidden, so the desktop layout (a tablet turned to landscape,
  // a window widened) puts it away, as the Navbar's drawer is. No focus moves: the Contents button
  // hides too.
  useEffect(() => {
    if (!isOpen) return
    const desktop = window.matchMedia(DESKTOP_LAYOUT)
    const onChange = () => { if (desktop.matches) { setAnimates(false); setIsOpen(false) } }
    desktop.addEventListener('change', onChange)
    return () => desktop.removeEventListener('change', onChange)
  }, [isOpen])

  // Runs only once the drawer is closed, so nothing can throw the jump back.
  // useLayoutEffect rather than useEffect so the scroll lands before the
  // browser paints — no frame shows the old offset with the drawer already gone.
  useLayoutEffect(() => {
    if (isOpen) return
    const href = pendingJump.current
    if (!href) return
    pendingJump.current = null
    scrollToSection(href)
    noteJump()
  }, [isOpen])

  // The Contents button takes back the focus a closing drawer held, or that a key's close left on
  // nothing, unless focus has moved on; a tap's or a click's close gives up any focus in the drawer.
  // A link that stays still holds it here: no engine moves focus off an inert element this soon.
  useLayoutEffect(() => {
    if (isOpen) return
    const inDrawer = drawerRef.current?.contains(document.activeElement) ? document.activeElement : null
    const held = returnFocus.current || !!inDrawer
    const byPointer = closedByPointer.current
    returnFocus.current = false
    closedByPointer.current = false
    if (byPointer) {
      if (inDrawer instanceof HTMLElement) giveUpFocus(inDrawer)
    } else if (held && focusLeftNowhere(drawerRef.current)) {
      buttonRef.current?.focus({ preventScroll: true })
    }
  }, [isOpen])

  // pan-y is only safe while the list has somewhere to scroll. overscroll-behavior
  // contain only blocks chaining at a real scroll boundary, so on a list that fits
  // there is no boundary and pan-y hands the drag straight to the page behind.
  // Measured from the element rather than counted from links, because sorting,
  // filtering and the scroll-spy all change the list's height. Measuring here runs
  // before paint, so the first frame is already correct; the observer keeps it true
  // if the content or the 70vh box changes while the drawer is open.
  useLayoutEffect(() => {
    if (!isOpen) return
    const scroller = scrollerRef.current
    const list = listRef.current
    if (!scroller || !list) return

    const measure = () => setListScrolls(scroller.scrollHeight > scroller.clientHeight)
    measure()

    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    observer.observe(list)
    return () => observer.disconnect()
  }, [isOpen])

  const handleLinkClick = (href: string, byKey: boolean) => {
    onNavigate?.(href)
    pendingJump.current = href
    close(byKey)
  }

  return (
    <>
      {/* Floating button — only visible on mobile */}
      <button
        ref={buttonRef}
        onClick={e => open(pressedByKey(e))}
        className="lg:hidden fixed bottom-6 right-4 z-40 flex items-center gap-2 px-4 py-2.5 bg-secondary border border-gray-700 hover:border-cyan-500/50 rounded-full shadow-lg shadow-black/40 text-sm font-medium text-gray-200 hover:text-white transition-all duration-200"
        aria-label="Open table of contents"
      >
        <List className="w-4 h-4 text-cyan-400" />
        Contents
      </button>

      {/* Backdrop */}
      {isOpen && (
        <div
          ref={backdropRef}
          className="lg:hidden fixed inset-0 z-50 bg-black/60"
          // No backdrop blur: on iOS a full-screen backdrop-filter holds a 3x copy of the page.
          // Holds the page still without pinning the body. touch-action only
          // suppresses browser-handled gestures, so the tap-to-close below
          // still fires.
          style={{ touchAction: 'none' }}
          onClick={() => close(false)}
        />
      )}

      {/* Bottom drawer — inert when closed: it only slides out of view, so without
          inert its links stay in the tab order and the a11y tree while hidden */}
      <nav
        ref={drawerRef}
        aria-labelledby={headingId}
        inert={!isOpen}
        className={`lg:hidden fixed bottom-0 left-0 right-0 z-50 bg-secondary border-t border-gray-700 rounded-t-2xl shadow-2xl ${animates ? 'transition-transform duration-300 ease-out' : 'transition-none'} ${isOpen ? 'translate-y-0' : 'translate-y-full'
          }`}
        // The shell and the backdrop together cover the viewport, so this is
        // the other half of holding the page still — a drag on the header must
        // not scroll what is behind it.
        style={{ maxHeight: '70vh', touchAction: 'none' }}
      >
        {/* Drawer header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-700">
          <div className="p-1.5 bg-cyan-500/10 rounded-lg">
            <List className="w-4 h-4 text-cyan-400" />
          </div>
          <h2 id={headingId} className="text-base font-bold text-white flex-1">Contents</h2>
          <button
            onClick={e => close(pressedByKey(e))}
            aria-label="Close table of contents"
            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-gray-700/50 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Drawer content */}
        <div
          ref={scrollerRef}
          className="overflow-y-auto custom-scrollbar px-3 py-3 focus-inset"
          // pan-y opts this list back in, since touch-action on the shell above
          // governs descendants — but only once it has somewhere to scroll, or
          // the drag chains to the page. overscroll-behavior stops it chaining
          // at either end when it does scroll.
          style={{
            maxHeight: 'calc(70vh - 56px)',
            overscrollBehavior: 'contain',
            touchAction: listScrolls ? 'pan-y' : 'none',
          }}
        >
          <ul ref={listRef} className="space-y-1">
            {links.map((linkGroup, index) => {
              const isCurrentLevel = currentLevel === linkGroup.title

              return (
                <li key={index} className="group">
                  <a
                    ref={noteFocus}
                    href={linkGroup.mainLink}
                    onClick={(e) => { e.preventDefault(); handleLinkClick(linkGroup.mainLink, pressedByKey(e)) }}
                    className={`flex items-center gap-2 text-sm font-medium px-2 py-2 rounded-lg transition-all duration-200 ${isCurrentLevel
                        ? 'bg-gradient-to-r from-cyan-600/20 to-cyan-500/10 text-cyan-400 border-l-2 border-cyan-400'
                        : 'text-gray-200 hover:text-white hover:bg-gray-700/50 border-l-2 border-transparent hover:border-gray-600'
                      }`}
                  >
                    <ChevronRight className={`w-4 h-4 transition-all duration-200 ${isCurrentLevel ? 'rotate-90 text-cyan-400' : ''}`} />
                    <span className="flex-1">{linkGroup.title}</span>
                  </a>

                  {linkGroup.subLinks && (
                    <ul className="ml-4 space-y-1 mt-1">
                      {linkGroup.subLinks.map((subLink, subIndex) => {
                        const isActive = activeSection === subLink.href.substring(1)
                        return (
                          <li key={subIndex}>
                            <a
                              ref={noteFocus}
                              href={subLink.href}
                              aria-current={isActive ? 'location' : undefined}
                              onClick={(e) => { e.preventDefault(); handleLinkClick(subLink.href, pressedByKey(e)) }}
                              className={`flex items-center gap-2 text-sm px-3 py-1.5 rounded-lg transition-all duration-200 ${isActive
                                  ? 'text-cyan-400 bg-cyan-500/10 font-medium'
                                  : 'text-gray-300 hover:text-cyan-400 hover:bg-gray-700/30'
                                }`}
                            >
                              <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 transition-colors ${isActive ? 'bg-cyan-400' : 'bg-gray-600'
                                }`} />
                              <span className="flex-1"><TieredTitle text={subLink.title} /></span>
                            </a>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      </nav>
    </>
  )
}