import { buildSlugMap, sectionAnchor, slugifyPlace } from './slugify'
import { hashTarget } from './hashTarget'

// The ids the detail pages render, and what a link to one shows on landing. The pages build
// their ids with these builders and the hover warm (usePrefetch) resolves a link's anchor
// through the same ones, so what a link warms can't drift from where it lands; the pages also
// pick the gallery they load first through them. The seed check builds the level, type, and
// walkthrough ids the same way (server/scripts/db/page_anchors.py).

/** A level page's section for one location. */
export const levelSectionId = (locationName: string): string => slugifyPlace(locationName)
/** A level page's card. */
export const levelCardId = (id: number): string => `collectible-${id}`
/** A type page's group for one level. */
export const typeLevelId = (levelName: string): string => slugifyPlace(levelName)
/** A type page's section for one level's location. */
export const typeSectionId = (levelName: string, locationName: string): string =>
  slugifyPlace(`${levelName}-${locationName}`)

/** How many cards show where a link lands, its top included: three, for windows 1,200 px tall. */
const CARDS_IN_VIEW = 3
/** The same for walkthrough sections with images, which run about as tall as cards. */
const SECTIONS_IN_VIEW = 3

/** An id a page renders, in document order, and the first card a jump to it shows. */
export interface PageAnchor {
  id: string
  start: number
}

type LocationLike<C> = { location_name: string; collectibles: readonly C[] }
type LevelLike<C> = { level_name: string; locations: readonly LocationLike<C>[] }
type TitledCard = { id: number; title: string }

/**
 * A type page's card ids: title slugs, numbered over the whole page in the API's order
 * (server/app/services/collectibles.py). Search copies that order in SQL: the slug rows'
 * sort keys in server/app/services/search.py, and PAGE_ORDER_SQL in server/scripts/search_eval.py.
 */
export function typeCardIds(levels: readonly LevelLike<TitledCard>[]): Map<number, string> {
  return buildSlugMap(levels.flatMap(level => level.locations.flatMap(loc => loc.collectibles)))
}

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
 * A type page's ids in render order: levels, their sections, then cards. A filtered or A-Z view
 * passes the whole page's card ids.
 */
export function typePageAnchors(
  levels: readonly LevelLike<TitledCard>[],
  cardIds: ReadonlyMap<number, string> = typeCardIds(levels),
): PageAnchor[] {
  const anchors: PageAnchor[] = []
  let start = 0
  for (const level of levels) {
    anchors.push({ id: typeLevelId(level.level_name), start })
    for (const location of level.locations) {
      anchors.push({ id: typeSectionId(level.level_name, location.location_name), start })
      for (const card of location.collectibles) {
        anchors.push({ id: cardIds.get(card.id)!, start: start++ })
      }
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

/** The id of the Comments header row, where a sign-in from the comment form returns. */
export const COMMENTS_ID = 'comments'

/** Whether an id names a comment, which a detail page shows after its last card or section. */
export const isCommentId = (id: string | null): boolean => id !== null && /^comment-\d+$/.test(id)

/**
 * Whether an anchor names a comment (isCommentId) or the Comments header row, decoded as the
 * page reads a hash.
 */
export function isCommentAnchor(anchor?: string): boolean {
  const id = anchor ? hashTarget(`#${anchor}`) : null
  return id === COMMENTS_ID || isCommentId(id)
}

/**
 * The cards in view where a link lands: a run from where it lands or from the page's top, or the
 * last few for a comment or the comments, which follow them (the bell warms a comment's thread,
 * so the page opens there).
 */
function landingCards<C>(
  cards: readonly C[],
  anchors: readonly PageAnchor[],
  anchor?: string,
): C[] {
  if (isCommentAnchor(anchor)) return cards.slice(-CARDS_IN_VIEW)
  const from = landingStart(anchors, anchor) ?? 0
  return cards.slice(from, from + CARDS_IN_VIEW)
}

/** The cards a link to a level page with `anchor` shows on landing, in page order. */
export function levelLandingCards<C extends { id: number }>(
  locations: readonly LocationLike<C>[],
  anchor?: string,
): C[] {
  const cards = locations.flatMap(location => location.collectibles)
  return landingCards(cards, levelPageAnchors(locations), anchor)
}

/** The cards a link to a type page with `anchor` shows on landing, in page order. */
export function typeLandingCards<C extends TitledCard>(
  levels: readonly LevelLike<C>[],
  anchor?: string,
): C[] {
  const cards = levels.flatMap(level => level.locations.flatMap(location => location.collectibles))
  return landingCards(cards, typePageAnchors(levels), anchor)
}

type WithImages = { images?: readonly unknown[] }
const hasImages = (item: WithImages) => (item.images?.length ?? 0) > 0

/**
 * The card or section whose gallery a page loads first: the first with images from where a link
 * with `anchor` lands (from the top when it names nothing the page renders), or the last with
 * images for a comment or the comments, which follow it. -1 when none has.
 */
function priorityIndex(
  items: readonly WithImages[],
  anchors: readonly PageAnchor[],
  anchor?: string,
): number {
  if (isCommentAnchor(anchor)) {
    return items.reduce((last, item, at) => (hasImages(item) ? at : last), -1)
  }
  const from = landingStart(anchors, anchor) ?? 0
  return items.findIndex((item, at) => at >= from && hasImages(item))
}

/** The card whose gallery a level page loads first, eagerly (priorityIndex). */
export function levelPriorityId(
  locations: readonly LocationLike<{ id: number } & WithImages>[],
  anchor?: string,
): number | undefined {
  const cards = locations.flatMap(location => location.collectibles)
  const at = priorityIndex(cards, levelPageAnchors(locations), anchor)
  return at < 0 ? undefined : cards[at].id
}

/** The same for the view a type page renders, with the whole page's card ids. */
export function typePriorityId(
  levels: readonly LevelLike<TitledCard & WithImages>[],
  cardIds: ReadonlyMap<number, string>,
  anchor?: string,
): number | undefined {
  const cards = levels.flatMap(level => level.locations.flatMap(location => location.collectibles))
  const at = priorityIndex(cards, typePageAnchors(levels, cardIds), anchor)
  return at < 0 ? undefined : cards[at].id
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

/**
 * The level or section `levels` renders under `id`, by the name it shows: a level's name, or a
 * section's heading as LocationHeading (CollectibleSection.tsx) draws it, "Level · Location"
 * (the location alone where it shares its level's name), the first in render order. Null when
 * none has it, a card's id included.
 */
export function typePlaceName(
  levels: readonly LevelLike<unknown>[],
  id: string | null,
): string | null {
  for (const level of levels) {
    if (typeLevelId(level.level_name) === id) return level.level_name
    for (const location of level.locations) {
      if (typeSectionId(level.level_name, location.location_name) !== id) continue
      return location.location_name === level.level_name
        ? location.location_name
        : `${level.level_name} \u00b7 ${location.location_name}`
    }
  }
  return null
}

type SectionLike = { section_title?: string; order: number; images?: readonly unknown[] }

/** A walkthrough page's section ids, in render order, by index. */
export function walkthroughPageAnchors(sections: readonly SectionLike[]): PageAnchor[] {
  return sections.map((section, index) => ({ id: sectionAnchor(section), start: index }))
}

/**
 * The sections with images a walkthrough link with `anchor` shows: three from where it lands,
 * or from the top for an anchor naming the objectives (above every section) or nothing, or the
 * last three for a comment or the comments.
 */
export function walkthroughLandingSections<S extends SectionLike>(
  walkthrough: { content: readonly S[] },
  anchor?: string,
): S[] {
  if (isCommentAnchor(anchor)) return walkthrough.content.filter(hasImages).slice(-SECTIONS_IN_VIEW)
  const start = landingStart(walkthroughPageAnchors(walkthrough.content), anchor) ?? 0
  return walkthrough.content.slice(start).filter(hasImages).slice(0, SECTIONS_IN_VIEW)
}

/** The index of the section whose gallery a walkthrough loads first (priorityIndex), or -1. */
export function walkthroughPriorityIndex(
  sections: readonly SectionLike[],
  anchor?: string,
): number {
  return priorityIndex(sections, walkthroughPageAnchors(sections), anchor)
}
