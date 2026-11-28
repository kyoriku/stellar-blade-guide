import { describe, it, expect } from 'vitest'
import {
  levelAnchorName, levelCardId, levelLandingCards, levelPageAnchors, levelSectionId, landingStart,
} from './pageAnchors'

// The ids a level page renders and the cards a link to one shows on landing, which the hover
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
    ['a comment, which the page data lacks: the top, until its thread loads', 'comment-5',
      [891, 892, 893]],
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
