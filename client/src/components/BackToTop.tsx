import { useState, useEffect, type RefObject } from 'react'
import { ArrowUp } from 'lucide-react'
import { replaceAddress } from '../utils/historyEntry'
import { noteJump } from '../hooks/useScrollMemory'
import { focusInPlace } from '../utils/focus'

// headingRef: the page's h1, which takes focus once the button has taken the page to the top and
// gone, so focus doesn't drop to the page.
export default function BackToTop({ onScrollToTop, headingRef }: {
  onScrollToTop?: () => void
  headingRef: RefObject<HTMLHeadingElement | null>
}) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    setVisible(window.scrollY > 500)
    const handleScroll = () => setVisible(window.scrollY > 500)
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  return (
    // Inert while hidden: it only fades out, so without inert it stays in the tab order.
    <button
      inert={!visible}
      onClick={() => {
        window.scrollTo({ top: 0, behavior: 'instant' })
        // Drops the hash only, keeping the query and the history entry's state.
        replaceAddress(window.location.pathname + window.location.search)
        noteJump()
        onScrollToTop?.()
        if (headingRef.current) focusInPlace(headingRef.current, { preventScroll: true })
      }}
      className={`hidden lg:flex items-center gap-2 px-4 py-2.5 w-full bg-secondary border border-gray-800 hover:border-cyan-500/50 rounded-lg text-sm font-medium text-gray-200 hover:text-white transition-all duration-300 cursor-pointer ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 pointer-events-none'}`}
      aria-label="Back to top"
    >
      <ArrowUp className="w-4 h-4 text-cyan-400" />
      Back to top
    </button>
  )
}