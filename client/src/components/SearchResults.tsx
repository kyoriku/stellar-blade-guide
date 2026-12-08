import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link, parsePath, useLocation, useNavigate } from 'react-router-dom'
import { Compass, Zap, Sparkles, BookOpen, Map, Layers, Book } from 'lucide-react'
import type { SearchResponse } from '../services/api'
import { errorMessage } from '../services/api'
import { usePrefetch } from '../hooks/usePrefetch'
import { optionId, SEARCH_UNAVAILABLE } from '../hooks/useSearchCombobox'
import { inPlace, isOpenAddress } from '../utils/openAddress'
import { pressedByPointer } from '../utils/pointerPress'
import { replaceRoute } from '../utils/historyEntry'

type Result = SearchResponse['results'][number]

interface SearchResultsProps {
  query: string
  data?: SearchResponse
  isLoading: boolean
  isError: boolean
  error?: unknown
  /**
   * A plain left click on a result; `stay` when it's the page already open, where nothing moves,
   * and `byPointer` when a press made it, not Enter or a screen reader.
   */
  onResultClick: (stay: boolean, byPointer?: boolean) => void
  activeIndex?: number
  /**
   * What warms the highlighted row: the arrow keys' rest ('key'), its list having stayed put
   * ('list'), or nothing yet, as for the first row of a list still being typed past.
   */
  warmBy: 'key' | 'list' | null
  /** The listbox's id, which the box names; each option's id is built from it. */
  listboxId: string
}

const KIND_ICONS = {
  collectibles:     Compass,
  upgrades:         Zap,
  cosmetics:        Sparkles,
  walkthrough:      BookOpen,
  level:            Map,
  type:             Layers,
  walkthrough_type: Book,
} as const

// How long the keyboard rests on a result before it warms: held arrow keys pass results faster.
const SETTLE_MS = 150

function parsePrefetchTarget(result: { kind: string; navigation_url: string }) {
  try {
    const [urlPart, anchor] = result.navigation_url.split('#')
    const parts = urlPart.split('/').filter(Boolean)
    // A type page (/{category}/{slug}) warms the same query as its items, with no anchor. An
    // item or walkthrough result warms what its anchor lands on (utils/pageAnchors.ts).
    const isCollectibleKind = ['collectibles', 'upgrades', 'cosmetics', 'type'].includes(result.kind)
    if (isCollectibleKind && parts.length >= 2)
      return { kind: 'collectible' as const, category: parts[0], typeSlug: parts[1], anchor }
    if (result.kind === 'walkthrough_type' && parts.length >= 2)
      return { kind: 'walkthrough-category' as const, type: parts[1] }
    if (result.kind === 'walkthrough' && parts.length >= 3)
      return { kind: 'walkthrough' as const, type: parts[1], slug: parts[2], anchor }
    if (result.kind === 'level' && parts.length >= 2)
      return { kind: 'level' as const, levelSlug: parts[1] }
  } catch {
    // malformed url — don't prefetch
  }
  return null
}

export function SearchResults({
  query,
  data,
  isLoading,
  isError,
  error,
  onResultClick,
  activeIndex = -1,
  warmBy,
  listboxId,
}: SearchResultsProps) {
  const { prefetchCollectiblesByType, prefetchWalkthroughBySlug, prefetchWalkthroughsByType, prefetchLevel } = usePrefetch()
  const navigate = useNavigate()
  const location = useLocation()

  // A plain left click on the address already open replaces its entry, so Back still leaves the
  // page. Link's own test compares the router's location as text, which misses a Greek anchor and
  // an address Contents or Back to top rewrote.
  const handleClick = (e: MouseEvent<HTMLAnchorElement>, url: string) => {
    // A click the browser takes (a new tab or window, a download), or one an earlier handler has
    // prevented, leaves this tab's search as it is, as a middle click does.
    if (e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return
    const open = isOpenAddress(url, location)
    // Focus goes back with the focus ring after Enter or a screen reader's activation.
    onResultClick(open && !parsePath(url).hash, pressedByPointer(e))
    if (!open) return
    e.preventDefault()
    replaceRoute(navigate, inPlace(url))
  }

  const warm = (result: Result) => {
    const target = parsePrefetchTarget(result)
    if (!target) return
    if (target.kind === 'walkthrough-category')
      prefetchWalkthroughsByType(target.type)
    else if (target.kind === 'collectible')
      void prefetchCollectiblesByType(target.typeSlug, target.category, target.anchor)
    else if (target.kind === 'walkthrough')
      void prefetchWalkthroughBySlug(target.type, target.slug, target.anchor)
    else if (target.kind === 'level')
      void prefetchLevel(target.levelSlug)
  }

  // The result the keyboard is on: the one focus is in, or else the highlight, once it warms.
  const [focused, setFocused] = useState<Result | null>(null)
  const highlighted = warmBy && !isLoading && activeIndex >= 0 ? data?.results[activeIndex] : undefined
  const resting = focused ?? highlighted
  // A list that has stayed put has rested already.
  const delay = !focused && warmBy === 'list' ? 0 : SETTLE_MS
  // The latest warm, for the effect below, which runs only when that result changes.
  const warmRef = useRef(warm)
  useEffect(() => { warmRef.current = warm })
  // Warms the result the keyboard rests on, as a hover does; held keys warm only where they stop.
  useEffect(() => {
    if (!resting) return
    const id = setTimeout(() => warmRef.current(resting), delay)
    return () => clearTimeout(id)
  }, [resting, delay])

  // Trimmed, like the search itself (useSearch): "x " is one character, not two.
  if (query.trim().length < 2) {
    return (
      <div className="px-4 py-6 text-sm text-gray-400 text-center">
        Search collectibles, walkthroughs, levels…
      </div>
    )
  }

  if (isLoading) {
    return (
      // Every box here mirrors the loaded row below, so the list does not shift
      // when results land: same wrapper padding, same lg:px-4/lg:mx-1, same
      // items-start + mt-0.5 on the icon. The bar heights are deliberately
      // shorter than the text they stand for (a skeleton bar should not fill its
      // line box), so space-y-2.5 makes up the difference: 16 + 10 + 12 matches
      // the real 20 + 2 + 16. Models a row WITH a snippet, which most have.
      <div className="lg:py-1">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-start gap-3 lg:px-4 lg:mx-1 py-3 animate-pulse">
            <div className="h-7 w-7 bg-gray-700 rounded-full flex-shrink-0 mt-0.5" />
            <div className="flex-1 space-y-2.5">
              <div className="h-4 bg-gray-700 rounded w-1/2" />
              <div className="h-3 bg-gray-700/60 rounded w-3/4" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (isError) {
    return (
      <div className="px-4 py-6 text-sm text-gray-400 text-center">
        {errorMessage(error, SEARCH_UNAVAILABLE)}
      </div>
    )
  }

  if (!data || data.total === 0) {
    return (
      <div className="px-4 py-6 text-sm text-gray-400 text-center">
        No results for &ldquo;{query}&rdquo;
      </div>
    )
  }

  return (
    // Desktop only, and the breakpoint is not arbitrary: the two consumers are
    // split on it — SearchTrigger is `hidden lg:block`, the mobile drawer is
    // `lg:hidden`. Desktop needs this because SearchResults sits directly
    // against the dropdown's `rounded-xl overflow-hidden` panel, so without it
    // the first and last row's `mx-1 rounded-lg` hover background collides with
    // the panel's corners. Mobile supplies its own `px-4 py-2` wrapper, so here
    // it only doubled up.
    <div role="listbox" id={listboxId} aria-label="Search results" className="lg:py-1">
      {data.results.map((result, i) => {
        const Icon = KIND_ICONS[result.kind]
        const isActive = i === activeIndex
        return (
          <Link
            key={`${result.kind}-${result.id}`}
            // An option of the box's listbox: focus stays in the box, and the arrow keys move
            // through the list. Still a link, so every click and tap works as one.
            role="option"
            id={optionId(listboxId, i)}
            aria-selected={isActive}
            tabIndex={-1}
            to={result.navigation_url}
            // Never Link's own test, which would replace a card picked again after Contents or
            // Back to top moved away.
            replace={false}
            // The highlighted row, which the panel keeps in view.
            data-active={isActive || undefined}
            onClick={e => handleClick(e, result.navigation_url)}
            onMouseEnter={() => warm(result)}
            onFocus={() => setFocused(result)}
            onBlur={() => setFocused(null)}
            className={`group flex items-start gap-3 lg:px-4 py-3 transition-colors rounded-lg lg:mx-1 ${
              isActive ? 'bg-gray-800/70' : 'hover:bg-gray-800/50'
            }`}
          >
            {Icon && (
              <span className="p-1.5 rounded-full shrink-0 mt-0.5 bg-cyan-500/20 text-cyan-400">
                <Icon className="w-4 h-4" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-gray-100 truncate">{result.title}</p>
              {result.snippet && (
                <p className="text-xs text-gray-300 truncate mt-0.5">{result.snippet}</p>
              )}
            </div>
          </Link>
        )
      })}
    </div>
  )
}