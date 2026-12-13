import { useState, useEffect, type RefObject } from 'react'
import { ArrowUp } from 'lucide-react'
import { useFloatingControl } from '../hooks/useFloatingControl'
import { replaceAddress } from '../utils/historyEntry'
import { noteJump } from '../hooks/useScrollMemory'
import { focusInPlace, pressedByKey } from '../utils/focus'

// headingRef: the page's h1, which takes focus once a key on the button has taken the page to the top
// and the button has gone, so focus doesn't drop to the page. A tap moves none: on iOS a tap focuses
// nothing, and focus moved by one made a pinch zoom likelier to kill the tab on a long page.
export default function MobileBackToTop({ headingRef }: {
  headingRef: RefObject<HTMLHeadingElement | null>
}) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    setVisible(window.scrollY > 500)
    const handleScroll = () => setVisible(window.scrollY > 500)
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  // Held for the whole mount, not just while `visible`, so the attribute never
  // toggles mid-scroll. See Footer's pb-20 variant.
  useFloatingControl()

  if (!visible) return null

  return (
    <button
      onClick={e => {
        window.scrollTo({ top: 0, behavior: 'instant' })
        // Drops the hash only, keeping the query and the history entry's state.
        replaceAddress(window.location.pathname + window.location.search)
        noteJump()
        if (pressedByKey(e) && headingRef.current) focusInPlace(headingRef.current, { preventScroll: true })
      }}
      className="lg:hidden fixed bottom-6 left-4 z-40 flex items-center gap-2 px-4 py-2.5 bg-secondary border border-gray-700 hover:border-cyan-500/50 rounded-full shadow-lg shadow-black/40 text-sm font-medium text-gray-200 hover:text-white transition-all duration-200 cursor-pointer"
      aria-label="Back to top"
    >
      <ArrowUp className="w-4 h-4 text-cyan-400" />
      Top
    </button>
  )
}