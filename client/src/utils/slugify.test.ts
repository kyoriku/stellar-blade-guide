import { describe, it, expect } from 'vitest'
import { slugifyTitle, buildSlugMap, slugifySection, sectionAnchor, slugifyPlace } from './slugify'

// These cases mirror server/tests/test_slugify.py one-for-one: the server's
// _slugify_title/_build_slug_map must stay byte-identical to these functions
// (search-result anchors are generated server-side and resolved client-side),
// so the contract is pinned from both sides.

describe('slugifyTitle', () => {
  it('turns a single star into 1', () => {
    expect(slugifyTitle('Ranged Enhancement Gear ★ / Supply Box')).toBe(
      'ranged-enhancement-gear-1-supply-box',
    )
  })

  it('turns a double star into 2', () => {
    expect(slugifyTitle('Ranged Enhancement Gear ★★ / Supply Box')).toBe(
      'ranged-enhancement-gear-2-supply-box',
    )
  })

  it('turns a triple star into 3', () => {
    expect(slugifyTitle('Ranged Enhancement Gear ★★★')).toBe('ranged-enhancement-gear-3')
  })

  it('produces distinct slugs for star variants', () => {
    const slugs = new Set([
      slugifyTitle('Gear ★'),
      slugifyTitle('Gear ★★'),
      slugifyTitle('Gear ★★★'),
    ])
    expect(slugs.size).toBe(3)
  })

  it("drops a tier's hollow stars and counts its filled ones", () => {
    expect(slugifyTitle('Gold Gear \u2605\u2606\u2606')).toBe('gold-gear-1')
    expect(slugifyTitle('Gold Gear \u2605\u2605\u2606')).toBe('gold-gear-2')
    expect(slugifyTitle('Gold Gear \u2605\u2605\u2605')).toBe('gold-gear-3')
    expect(slugifyTitle('Ranged Enhancement Gear \u2605\u2606\u2606 / Supply Box')).toBe(
      'ranged-enhancement-gear-1-supply-box',
    )
  })

  it('drops a hollow star where it stands, as it does an apostrophe', () => {
    expect(slugifyTitle('Gear \u2605\u2606\u2605')).toBe('gear-2')
    expect(slugifyTitle('Gear\u2606s')).toBe('gears')
  })

  it('leaves star-free titles unchanged', () => {
    expect(slugifyTitle('Supply Camp')).toBe('supply-camp')
  })

  it('strips apostrophes', () => {
    expect(slugifyTitle("Legionnaire 451's Resolution")).toBe('legionnaire-451s-resolution')
  })

  it('turns a curly apostrophe into a hyphen, as any other mark', () => {
    expect(slugifyTitle('Aaron\u2019s Journal')).toBe('aaron-s-journal')
    expect(slugifyTitle('Aaron\u2018s Journal')).toBe('aaron-s-journal')
  })

  it('takes the accent off a Latin letter, composed or not', () => {
    expect(slugifyTitle('Cryo Caf\u00e9 Vanilla')).toBe('cryo-cafe-vanilla')
    expect(slugifyTitle('Cryo Cafe\u0301 Vanilla')).toBe('cryo-cafe-vanilla')
    expect(slugifyTitle('CRYO CAF\u00c9')).toBe('cryo-cafe')
  })

  it('takes every accent off a letter', () => {
    expect(slugifyTitle('Ni\u1ec7m')).toBe('niem')
    expect(slugifyTitle('Caf\u00e9\u0301')).toBe('cafe')
  })

  it('keeps a Greek letter with its tonos', () => {
    expect(slugifyTitle('\u03ac\u03b2')).toBe('\u03ac\u03b2')
    expect(slugifyTitle('\u03b1\u0301\u03b2')).toBe('\u03b1-\u03b2')
  })

  it('still turns a letter with no accent to take off into a hyphen', () => {
    expect(slugifyTitle('Sm\u00f8rrebr\u00f8d')).toBe('sm-rrebr-d')
    expect(slugifyTitle('Stra\u00dfe')).toBe('stra-e')
  })

  it('takes accents off before the star and apostrophe steps', () => {
    expect(slugifyTitle('Caf\u00e9 \u2605')).toBe('cafe-1')
    expect(slugifyTitle("Caf\u00e9's Can")).toBe('cafes-can')
    expect(slugifyTitle('Caf\u00e9\u2019s Can')).toBe('cafe-s-can')
  })
})

describe('buildSlugMap', () => {
  it('suffixes duplicates positionally in iteration order', () => {
    const m = buildSlugMap([
      { id: 5, title: 'Body Core' },
      { id: 9, title: 'Body Core' },
      { id: 12, title: 'Body Core' },
    ])
    expect(m.get(5)).toBe('body-core-1')
    expect(m.get(9)).toBe('body-core-2')
    expect(m.get(12)).toBe('body-core-3')
  })

  it('leaves unique titles bare', () => {
    const m = buildSlugMap([
      { id: 1, title: 'Body Core' },
      { id: 2, title: 'Supply Camp' },
    ])
    expect(m.get(1)).toBe('body-core')
    expect(m.get(2)).toBe('supply-camp')
  })

  it('is order-dependent (the anchor contract)', () => {
    const a = { id: 1, title: 'Supply Box' }
    const b = { id: 2, title: 'Supply Box' }
    const forward = buildSlugMap([a, b])
    const reversed = buildSlugMap([b, a])
    expect(forward.get(1)).toBe('supply-box-1')
    expect(forward.get(2)).toBe('supply-box-2')
    expect(reversed.get(2)).toBe('supply-box-1')
    expect(reversed.get(1)).toBe('supply-box-2')
  })

  it('keeps star variants distinct and bare', () => {
    const m = buildSlugMap([
      { id: 1, title: 'Gear ★' },
      { id: 2, title: 'Gear ★★' },
      { id: 3, title: 'Gear ★★★' },
    ])
    expect(m.get(1)).toBe('gear-1')
    expect(m.get(2)).toBe('gear-2')
    expect(m.get(3)).toBe('gear-3')
  })

  it('keeps three-slot tiers distinct and bare', () => {
    const m = buildSlugMap([
      { id: 1, title: 'Gear \u2605\u2606\u2606' },
      { id: 2, title: 'Gear \u2605\u2605\u2606' },
      { id: 3, title: 'Gear \u2605\u2605\u2605' },
    ])
    expect(m.get(1)).toBe('gear-1')
    expect(m.get(2)).toBe('gear-2')
    expect(m.get(3)).toBe('gear-3')
  })

  it('numbers a built-in name like any other title', () => {
    const m = buildSlugMap([
      { id: 1, title: 'Constructor' },
      { id: 2, title: 'Constructor' },
      { id: 3, title: 'toString' },
    ])
    expect(m.get(1)).toBe('constructor-1')
    expect(m.get(2)).toBe('constructor-2')
    expect(m.get(3)).toBe('tostring')
  })

  it('numbers titles that differ only by an accent', () => {
    const m = buildSlugMap([
      { id: 1, title: 'Cafe Mocha' },
      { id: 2, title: 'Caf\u00e9 Mocha' },
    ])
    expect(m.get(1)).toBe('cafe-mocha-1')
    expect(m.get(2)).toBe('cafe-mocha-2')
  })
})

// Walkthrough section ids. Search links straight to a section, so _section_anchor in
// server/app/services/search.py builds the same id, and server/tests/test_slugify.py
// pins the server side.

describe('slugifySection', () => {
  it('hyphenates the words of a title', () => {
    expect(slugifySection('Catching a Whale Shark')).toBe('catching-a-whale-shark')
  })

  it('removes apostrophes rather than hyphenating them', () => {
    expect(slugifySection("Finding Frank's Bag")).toBe('finding-franks-bag')
  })

  it('drops the period after a leading number', () => {
    expect(slugifySection('1. Vibrant Cat')).toBe('1-vibrant-cat')
  })

  it('drops parentheses at the end of a title', () => {
    expect(slugifySection('Belial (First Encounter)')).toBe('belial-first-encounter')
  })

  it('drops parentheses at the start of a title', () => {
    expect(slugifySection('(Optional) Finding the Cat')).toBe('optional-finding-the-cat')
  })

  it('drops Greek letters, unlike slugifyTitle', () => {
    expect(slugifySection('Chapter of Trial 1-\u03b2')).toBe('chapter-of-trial-1')
    expect(slugifyTitle('Chapter of Trial 1-\u03b2')).toBe('chapter-of-trial-1-\u03b2')
  })
})

describe('sectionAnchor', () => {
  it("uses a titled section's slug", () => {
    expect(sectionAnchor({ section_title: "Finding Frank's Bag", order: 2 })).toBe('finding-franks-bag')
  })

  it('uses section-{order} for an untitled section', () => {
    expect(sectionAnchor({ order: 1 })).toBe('section-1')
  })

  it('treats an empty title as untitled', () => {
    expect(sectionAnchor({ section_title: '', order: 2 })).toBe('section-2')
  })

  it('writes a whole-number order without a decimal point', () => {
    // A seed file's 2.0 reaches the page as the number 2; the server writes it the same way.
    expect(sectionAnchor({ order: 2.0 })).toBe('section-2')
  })

  it('is empty for a Greek-only title, where the server gives no anchor', () => {
    expect(sectionAnchor({ section_title: '\u03b1\u03b2\u03b3', order: 3 })).toBe('')
  })
})

// Level and location section ids on the level and type pages. The seed check's slugify_place
// (server/scripts/db/page_anchors.py) builds the same ids, and server/tests/test_page_anchors.py
// pins the same cases.
describe('slugifyPlace', () => {
  it('hyphenates spaces and keeps digits', () => {
    expect(slugifyPlace('Cargo Lift 121')).toBe('cargo-lift-121')
  })

  it('drops parentheses', () => {
    expect(slugifyPlace('Eidos 7 (Revisited)')).toBe('eidos-7-revisited')
  })

  it('drops straight and curly apostrophes', () => {
    expect(slugifyPlace("Lyle's General Store")).toBe('lyles-general-store')
    expect(slugifyPlace('Sisters\u2019 Junk')).toBe('sisters-junk')
  })

  it('builds a type page id from level and location', () => {
    expect(slugifyPlace("Xion-Lyle's General Store")).toBe('xion-lyles-general-store')
  })

  it('keeps an en dash, so the A-Z section id is unchanged', () => {
    expect(slugifyPlace('All-A\u2013Z')).toBe('all-a\u2013z')
  })

  it('turns a run of spaces and tabs into one hyphen', () => {
    expect(slugifyPlace('Scrap  Plains\tWest')).toBe('scrap-plains-west')
  })

  it('counts a no-break space and a byte order mark as spaces', () => {
    expect(slugifyPlace('Burning\u00a0Xion')).toBe('burning-xion')
    expect(slugifyPlace('The\ufeffArk')).toBe('the-ark')
  })

  it('keeps an information separator and a next line, which JavaScript never counts as spaces', () => {
    expect(slugifyPlace('A\u001cB')).toBe('a\u001cb')
    expect(slugifyPlace('A\u0085B')).toBe('a\u0085b')
  })
})
