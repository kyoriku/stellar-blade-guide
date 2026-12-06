import { describe, it, expect } from 'vitest'
import {
  isCommentAnchor, isCommentId, levelAnchorName, levelCardId, levelLandingCards, levelPageAnchors,
  levelPriorityId, levelSectionId, landingStart, typeCardIds, typeLandingCards, typeLevelId,
  typePageAnchors, typePlaceName, typePriorityId, typeSectionId, walkthroughLandingSections,
  walkthroughPageAnchors, walkthroughPriorityIndex,
} from './pageAnchors'

// The ids the detail pages render and what a link to one shows on landing, which the hover
// warm downloads. Plain file names stand in for image URLs: the image pipeline's manifest check
// counts R2 URLs in client source as live references.

const card = (id: number, images = 1) => ({
  id,
  images: Array.from({ length: images }, (_, i) => ({ url: `${id}-${i}.webp`, alt: `${id}` })),
})

// Xion in miniature, in page order: a one-card section, an imageless card and the last card.
const XION = [
  { location_name: 'Safehouse', collectibles: [card(891), card(892), card(893), card(894)] },
  { location_name: 'Main Gate', collectibles: [card(987), card(1017)] },
  { location_name: "Lyle's General Store", collectibles: [card(997), card(998, 0), card(999)] },
  { location_name: 'Presence Chamber', collectibles: [card(1040)] },
  { location_name: 'The Ark', collectibles: [card(1041), card(1042)] },
]

const ids = (cards: { id: number }[]) => cards.map(c => c.id)

describe('the level page ids', () => {
  it.each([
    ['Gwen Hair Salon', 'gwen-hair-salon'],
    ["Lyle's General Store", 'lyles-general-store'],
    ['Sisters\u2019 Junk', 'sisters-junk'],
    ['Cargo Lift 121', 'cargo-lift-121'],
  ])('names the section for %s %s', (name, id) => {
    expect(levelSectionId(name)).toBe(id)
  })

  it('names a card by its id', () => {
    expect(levelCardId(914)).toBe('collectible-914')
  })

  it('lists each section, then its cards, with the first card each one shows', () => {
    expect(levelPageAnchors(XION.slice(0, 2))).toEqual([
      { id: 'safehouse', start: 0 },
      { id: 'collectible-891', start: 0 },
      { id: 'collectible-892', start: 1 },
      { id: 'collectible-893', start: 2 },
      { id: 'collectible-894', start: 3 },
      { id: 'main-gate', start: 4 },
      { id: 'collectible-987', start: 4 },
      { id: 'collectible-1017', start: 5 },
    ])
  })
})

describe('the cards a level link shows on landing', () => {
  it.each<[string, string | undefined, number[]]>([
    ['no anchor: the page top', undefined, [891, 892, 893]],
    ['an empty anchor: the page top', '', [891, 892, 893]],
    ['a section: its first three cards; a name without its apostrophe; an imageless card counts',
      'lyles-general-store', [997, 998, 999]],
    ['a two-card section runs into the next', 'main-gate', [987, 1017, 997]],
    ['a one-card section runs into the next', 'presence-chamber', [1040, 1041, 1042]],
    ['a card: it and the next two', 'collectible-892', [892, 893, 894]],
    ["a section's last card runs into the next section", 'collectible-894', [894, 987, 1017]],
    ["the page's last card", 'collectible-1042', [1042]],
    ['a card the page lacks: the page top, where it lands', 'collectible-9999', [891, 892, 893]],
    ['a section the page lacks: the page top', 'gwen-hair-salon', [891, 892, 893]],
    ['ids are case-sensitive, as getElementById is', 'Main-Gate', [891, 892, 893]],
    ["a comment: the page's last cards, above its thread", 'comment-5', [1040, 1041, 1042]],
    ['a comment escaped', 'comment%2D5', [1040, 1041, 1042]],
    ['the comments, as for a comment', 'comments', [1040, 1041, 1042]],
    ['not a comment: the page top', 'comment-5x', [891, 892, 893]],
    ['an escape decodes, as the page reads a hash', 'lyles%2Dgeneral-store', [997, 998, 999]],
    ["an escape that doesn't decode: the page top", '%E0%A4%A', [891, 892, 893]],
  ])('%s', (_, anchor, expected) => {
    expect(ids(levelLandingCards(XION, anchor))).toEqual(expected)
  })

  it('takes the first element holding an id, as getElementById does', () => {
    // A location whose id is also a card's: the card renders first, in Safehouse.
    const clash = [...XION, { location_name: 'Collectible 892', collectibles: [card(5000)] }]
    expect(ids(levelLandingCards(clash, 'collectible-892'))).toEqual([892, 893, 894])
    expect(landingStart(levelPageAnchors(clash), 'collectible-892')).toBe(1)
  })

  it('a comment: the last three cards, an imageless one included', () => {
    const tail = [...XION, { location_name: 'Burning Xion', collectibles: [card(1049, 0)] }]
    expect(ids(levelLandingCards(tail, 'comment-5'))).toEqual([1041, 1042, 1049])
  })

  it('shows nothing on a page with no cards', () => {
    expect(levelLandingCards([], undefined)).toEqual([])
    expect(levelLandingCards([], 'safehouse')).toEqual([])
  })
})

describe('what a level link names', () => {
  // A place whose id is also a card's: the card renders first, in Safehouse.
  const TITLED = [
    { location_name: 'Safehouse', collectibles: [{ id: 891, title: 'Safehouse Supply Camp' }] },
    { location_name: 'Collectible 891', collectibles: [{ id: 5000, title: 'Clash' }] },
  ]

  it.each<[string, string | null, string | null]>([
    ['a section, by its place', 'safehouse', 'Safehouse'],
    ['a card, by its title, before a section with the same id', 'collectible-891', 'Safehouse Supply Camp'],
    ['nothing the page renders', 'gwen-hair-salon', null],
    ['no id', null, null],
  ])('%s', (_, id, name) => {
    expect(levelAnchorName(TITLED, id)).toBe(name)
  })
})

describe('the card whose gallery a level page loads first', () => {
  // Xion with imageless cards opening and closing Safehouse, and a section closing the page.
  const LEVEL = [
    { location_name: 'Safehouse', collectibles: [card(890, 0), card(891), card(892, 0)] },
    ...XION.slice(1),
    { location_name: 'Burning Xion', collectibles: [card(1049, 0)] },
  ]

  it.each<[string, string | undefined, number | undefined]>([
    ['no anchor: the first with images from the top', undefined, 891],
    ['a section: its first card', 'main-gate', 987],
    ['a card', 'collectible-1017', 1017],
    ['an imageless card: the next with images', 'collectible-998', 999],
    ["an imageless card closing a section: the next section's first", 'collectible-892', 987],
    ['no card with images from where it lands', 'burning-xion', undefined],
    ['an anchor that names nothing: the top, where the page opens', 'gwen-hair-salon', 891],
    ['a comment: the last with images, above its thread', 'comment-5', 1042],
    ['the comments, as for a comment', 'comments', 1042],
    ['an escape decodes, as the page reads a hash', 'lyles%2Dgeneral-store', 997],
  ])('%s', (_, anchor, expected) => {
    expect(levelPriorityId(LEVEL, anchor)).toBe(expected)
  })

  it('has none on a page with no images', () => {
    const imageless = [{ location_name: 'Nest', collectibles: [card(1, 0)] }]
    expect(levelPriorityId(imageless, undefined)).toBeUndefined()
  })
})

const doc = (id: number, title: string) => ({ ...card(id), title })

// A type page in miniature, in page order: a title three times over, a one-card section, a
// level and location both named Nest, and a Greek passcode.
const DOCS = [
  { level_name: 'Eidos 7', locations: [
    { location_name: 'Silent Street', collectibles: [doc(102, "Aaron's Journal"), doc(101, 'Supply Box')] },
  ] },
  { level_name: 'Xion', locations: [
    { location_name: 'Gwen Hair Salon', collectibles: [doc(914, 'Plastic Hearts, Vol. 5'), doc(916, 'Help Wanted'), doc(917, 'Supply Box')] },
    { location_name: "Lyle's General Store", collectibles: [doc(997, 'Passcode \u03b8\u03bc\u03ba')] },
  ] },
  { level_name: 'Nest', locations: [
    { location_name: 'Nest', collectibles: [doc(1060, 'Supply Box'), doc(1061, 'Nest')] },
  ] },
]

describe('the type page ids', () => {
  it('names a level and a section by place', () => {
    expect(typeLevelId('Eidos 7')).toBe('eidos-7')
    expect(typeSectionId('Xion', "Lyle's General Store")).toBe('xion-lyles-general-store')
  })

  it('numbers a title shown more than once over the whole page', () => {
    const ids = typeCardIds(DOCS)
    expect([ids.get(101), ids.get(917), ids.get(1060), ids.get(102)])
      .toEqual(['supply-box-1', 'supply-box-2', 'supply-box-3', 'aarons-journal'])
  })

  it('lists each level, its sections, then their cards', () => {
    expect(typePageAnchors(DOCS.slice(0, 1))).toEqual([
      { id: 'eidos-7', start: 0 },
      { id: 'eidos-7-silent-street', start: 0 },
      { id: 'aarons-journal', start: 0 },
      { id: 'supply-box', start: 1 },
    ])
  })
})

describe('the cards a type link shows on landing', () => {
  it.each<[string, string | undefined, number[]]>([
    ['no anchor: the page top', undefined, [102, 101, 914]],
    ['a level: its first three cards', 'xion', [914, 916, 917]],
    ['a section: its first three cards', 'xion-gwen-hair-salon', [914, 916, 917]],
    ['a one-card section runs into the next level', 'xion-lyles-general-store', [997, 1060, 1061]],
    ['a card numbered over the whole page: it and the next two', 'supply-box-2', [917, 997, 1060]],
    ['a title shown once', 'help-wanted', [916, 917, 997]],
    ['a title shown more than once has no bare id', 'supply-box', [102, 101, 914]],
    ['a level and a card share an id: the level renders first', 'nest', [1060, 1061]],
    ['a Greek id as written', 'passcode-\u03b8\u03bc\u03ba', [997, 1060, 1061]],
    ['a Greek id escaped, as the address holds it', 'passcode-%CE%B8%CE%BC%CE%BA', [997, 1060, 1061]],
    ['A-Z ids exist only in A-Z: the page top', 'all-a\u2013z', [102, 101, 914]],
    ['a level page id: the page top', 'collectible-914', [102, 101, 914]],
    ["a comment: the page's last cards", 'comment-5', [997, 1060, 1061]],
    ['the comments, as for a comment', 'comments', [997, 1060, 1061]],
  ])('%s', (_, anchor, expected) => {
    expect(ids(typeLandingCards(DOCS, anchor))).toEqual(expected)
  })
})

describe('the card whose gallery a type page loads first', () => {
  const pageIds = typeCardIds(DOCS)

  it.each<[string, string | undefined, number]>([
    ['no anchor: the top', undefined, 102],
    ['a level', 'xion', 914],
    ['a section', 'xion-lyles-general-store', 997],
    ['a card numbered over the whole page', 'supply-box-2', 917],
    ['an anchor that names nothing: the top', 'xion-gwen', 102],
    ['a comment: the last, above its thread', 'comment-5', 1061],
    ['the comments, as for a comment', 'comments', 1061],
  ])('%s', (_, anchor, expected) => {
    expect(typePriorityId(DOCS, pageIds, anchor)).toBe(expected)
  })

  it("reads a filtered view by the whole page's card ids", () => {
    // Without Eidos 7, the view's own numbering would make supply-box-2 the Nest one.
    const view = DOCS.slice(1)
    expect(typePriorityId(view, pageIds, 'supply-box-2')).toBe(917)
    expect(typePriorityId(view, pageIds, 'eidos-7-silent-street')).toBe(914)
  })

  it('reads the A-Z view, where only the cards keep their ids', () => {
    const cards = DOCS.flatMap(level => level.locations.flatMap(location => location.collectibles))
    const az = [{ level_name: 'All', locations: [{ location_name: 'A\u2013Z',
      collectibles: [...cards].sort((a, b) => a.title.localeCompare(b.title)) }] }]
    expect(typePriorityId(az, pageIds, 'help-wanted')).toBe(916)
    expect(typePriorityId(az, pageIds, 'xion-gwen-hair-salon')).toBe(102)
  })
})

describe('what a type link names', () => {
  it.each<[string, string | null, string | null]>([
    ['a level, by its name', 'xion', 'Xion'],
    ['a section, as its heading reads', 'eidos-7-silent-street', 'Eidos 7 \u00b7 Silent Street'],
    ['a section whose id drops its apostrophe', 'xion-lyles-general-store', "Xion \u00b7 Lyle's General Store"],
    ["a section that shares its level's name, by the location alone", 'nest-nest', 'Nest'],
    ['a card, which the page looks up itself', 'supply-box-2', null],
    ['the A-Z list, which no link names', 'all-a\u2013z', null],
    ['nothing the page renders', 'xion-gwen', null],
    ['no id', null, null],
  ])('%s', (_, id, name) => {
    expect(typePlaceName(DOCS, id)).toBe(name)
  })

  it('takes the first in render order, as getElementById does', () => {
    // Level A's section at B and the level A B share the id a-b.
    const levels = [
      { level_name: 'A', locations: [{ location_name: 'B', collectibles: [] }] },
      { level_name: 'A B', locations: [{ location_name: 'C', collectibles: [] }] },
    ]
    expect(typePlaceName(levels, 'a-b')).toBe('A \u00b7 B')
    // The other way round, the level A B renders first.
    expect(typePlaceName([...levels].reverse(), 'a-b')).toBe('A B')
  })
})

const section = (order: number, title?: string, images = 1) => ({ order, section_title: title, ...card(order, images) })

// All Fish in miniature: sections without images, an untitled one and a Greek-only title, whose
// id is empty, so nothing links it.
const FISH = {
  content: [
    section(1, 'Getting Started', 0), section(2, 'Goldfish'), section(3, 'Mudskipper'), section(4, 'Betta', 0),
    section(5, 'Halibut'), section(6, 'Ocean Sunfish'), section(7), section(8, '\u03b1\u03b2\u03b3'),
  ],
}

describe('the walkthrough page ids', () => {
  it('lists each section by index, an untitled one by its order', () => {
    expect(walkthroughPageAnchors(FISH.content.slice(0, 2))).toEqual([
      { id: 'getting-started', start: 0 },
      { id: 'goldfish', start: 1 },
    ])
    expect(walkthroughPageAnchors([section(3)])).toEqual([{ id: 'section-3', start: 0 }])
  })
})

describe('the sections with images a walkthrough link shows on landing', () => {
  it.each<[string, string | undefined, number[]]>([
    ['no anchor: the page top', undefined, [2, 3, 5]],
    ['a section: it and the next two with images', 'halibut', [5, 6, 7]],
    ['a section without images: the next three with', 'betta', [5, 6, 7]],
    ['the second section with images', 'mudskipper', [3, 5, 6]],
    ['an untitled section by its order', 'section-7', [7, 8]],
    ['a section the page lacks: the page top', 'whale-shark', [2, 3, 5]],
    ['a section near the end: it and the rest with images', 'ocean-sunfish', [6, 7, 8]],
    ['a comment: the last three with images, above its thread', 'comment-5', [6, 7, 8]],
    ['the comments, as for a comment', 'comments', [6, 7, 8]],
  ])('%s', (_, anchor, expected) => {
    expect(walkthroughLandingSections(FISH, anchor).map(s => s.order)).toEqual(expected)
  })

  it('takes the last three with images, past an imageless last section', () => {
    const tail = { content: [...FISH.content, section(9, 'Credits', 0)] }
    expect(walkthroughLandingSections(tail, 'comment-5').map(s => s.order)).toEqual([6, 7, 8])
  })
})

describe('a comment anchor', () => {
  it.each<[string | undefined, boolean]>([
    ['comment-5', true],
    ['comment%2D5', true],
    ['comment-', false],
    ['comment-5x', false],
    ['xcomment-5', false],
    ['Comment-5', false],
    ['comments', true],
    ['%63omments', true],
    ['Comments', false],
    ['comments-5', false],
    ['%E0%A4%A', false],
    [undefined, false],
  ])('%s: %s', (anchor, expected) => {
    expect(isCommentAnchor(anchor)).toBe(expected)
  })

  it("the comments' id names no comment, so nothing centres their heading", () => {
    expect(isCommentId('comments')).toBe(false)
  })
})

describe('the section whose gallery a walkthrough loads first', () => {
  it.each<[string, string | undefined, number]>([
    ['no anchor: the first with images from the top', undefined, 2],
    ['a section', 'halibut', 5],
    ['a section without images: the next with', 'betta', 5],
    ['the objectives, above every section: the top', 'objectives', 2],
    ['a section the page lacks: the top', 'whale-shark', 2],
    ['a comment: the last with images, above its thread', 'comment-5', 8],
    ['the comments, as for a comment', 'comments', 8],
  ])('%s', (_, anchor, expected) => {
    expect(FISH.content[walkthroughPriorityIndex(FISH.content, anchor)].order).toBe(expected)
  })

  it('has none when no section from where it lands has images', () => {
    const content = [section(1, 'Goldfish'), section(2, 'Nikke DLC Catches', 0)]
    expect(walkthroughPriorityIndex(content, 'nikke-dlc-catches')).toBe(-1)
  })
})
