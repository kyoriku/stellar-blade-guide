import { describe, it, expect } from 'vitest'
import { splitTier, tierSortKey } from './starTier'

describe('splitTier', () => {
  it('splits a three-slot tier off the end of a title, into its filled and hollow stars', () => {
    expect(splitTier('Gold Gear \u2605\u2606\u2606')).toEqual(['Gold Gear ', '\u2605', '\u2606\u2606'])
    expect(splitTier('Gold Gear \u2605\u2605\u2606')).toEqual(['Gold Gear ', '\u2605\u2605', '\u2606'])
    expect(splitTier('Gold Gear \u2605\u2605\u2605')).toEqual(['Gold Gear ', '\u2605\u2605\u2605', ''])
  })

  it('splits a run of filled stars alone', () => {
    expect(splitTier('Gold Gear \u2605')).toEqual(['Gold Gear ', '\u2605', ''])
  })

  it('splits a run of hollow stars alone', () => {
    expect(splitTier('Gold Gear \u2606\u2606\u2606')).toEqual(['Gold Gear ', '', '\u2606\u2606\u2606'])
  })

  it('leaves a title with no trailing stars whole', () => {
    expect(splitTier('Supply Box')).toEqual(['Supply Box', '', ''])
    expect(splitTier('Third Road / \u03bb\u03bb\u03bb')).toEqual(['Third Road / \u03bb\u03bb\u03bb', '', ''])
  })

  it('splits only a run at the very end', () => {
    expect(splitTier('Gear \u2605\u2606\u2606 / Supply Box')).toEqual(['Gear \u2605\u2606\u2606 / Supply Box', '', ''])
  })

  it('splits a title that is all stars', () => {
    expect(splitTier('\u2605\u2606\u2606')).toEqual(['', '\u2605', '\u2606\u2606'])
  })
})

describe('tierSortKey', () => {
  it("sorts a gear's tiers from one star to three, between the titles around them", () => {
    const titles = ['Gold Gear A', 'Gold Gear \u2605\u2605\u2605', 'Gold Gear', 'Gold Gear \u2605\u2606\u2606', 'Gold Gear \u2605\u2605\u2606']
    const sorted = [...titles].sort((a, b) => tierSortKey(a).localeCompare(tierSortKey(b)))
    expect(sorted).toEqual([
      'Gold Gear', 'Gold Gear \u2605\u2606\u2606', 'Gold Gear \u2605\u2605\u2606', 'Gold Gear \u2605\u2605\u2605', 'Gold Gear A',
    ])
  })
})
