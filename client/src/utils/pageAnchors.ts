import { slugifyPlace } from './slugify'
import { hashTarget } from './hashTarget'

// The ids a level page renders, and what a link to one shows on landing. The page builds its
// ids with these builders and the hover warm (usePrefetch) resolves a link's anchor through the
// same ones, so what a link warms can't drift from where it lands. The seed check builds the
// level ids the same way (server/scripts/db/page_anchors.py).

/** A level page's section for one location. */
export const levelSectionId = (locationName: string): string => slugifyPlace(locationName)
/** A level page's card. */
export const levelCardId = (id: number): string => `collectible-${id}`

/** How many cards show where a link lands, its top included: three, for windows 1,200 px tall. */
export const CARDS_IN_VIEW = 3

/** An id a page renders, in document order, and the first card a jump to it shows. */
export interface PageAnchor {
  id: string
  start: number
}

type LocationLike<C> = { location_name: string; collectibles: readonly C[] }

/** A level page's ids in its default view, in render order: each section, then its cards. */
export function levelPageAnchors(locations: readonly LocationLike<{ id: number }>[]): PageAnchor[] {
  const anchors: PageAnchor[] = []
  let start = 0
  for (const location of locations) {
    anchors.push({ id: levelSectionId(location.location_name), start })
    for (const card of location.collectibles) {
      anchors.push({ id: levelCardId(card.id), start: start++ })
    }
  }
  return anchors
}

/**
 * Where a link's anchor lands: the start of the first id that matches it, decoded as the page
 * reads a hash (hashTarget), as getElementById takes the first element holding an id. Null for
 * the top of the page: no anchor, one that doesn't decode, or one the page data doesn't hold,
 * where a link from another page opens it (ScrollToTop).
 */
export function landingStart(anchors: readonly PageAnchor[], anchor?: string): number | null {
  const id = anchor ? hashTarget(`#${anchor}`) : null
  return anchors.find(entry => entry.id === id)?.start ?? null
}

/** The cards in view where a link lands: a run from where it lands, or from the page's top. */
function landingCards<C>(cards: readonly C[], start: number | null): C[] {
  const from = start ?? 0
  return cards.slice(from, from + CARDS_IN_VIEW)
}

/** The cards a link to a level page with `anchor` shows on landing, in page order. */
export function levelLandingCards<C extends { id: number }>(
  locations: readonly LocationLike<C>[],
  anchor?: string,
): C[] {
  const cards = locations.flatMap(location => location.collectibles)
  return landingCards(cards, landingStart(levelPageAnchors(locations), anchor))
}

/**
 * What a level page renders under `id`, by the name it shows: a section's place or a card's
 * title, the first in render order, as getElementById finds it. Null when it renders nothing.
 */
export function levelAnchorName(
  locations: readonly LocationLike<{ id: number; title: string }>[],
  id: string | null,
): string | null {
  for (const location of locations) {
    if (levelSectionId(location.location_name) === id) return location.location_name
    const card = location.collectibles.find(c => levelCardId(c.id) === id)
    if (card) return card.title
  }
  return null
}
