import { describe, it, expect } from 'vitest'
import { filterParam, readFilters, withFilters, writesFilters, type OfferedFilters, type PageFilters } from './addressFilters'

const CYCLES = ['Base', 'NG+', 'NG++', 'DLC']
const SUBTYPES = ['Log Data', 'Journal', 'Messages', 'Announcements', 'Series', 'Books', 'Information', 'Promotions', 'Prayers']
const ALL: OfferedFilters = { cycles: CYCLES, subtypes: SUBTYPES, sort: true }
const DEFAULT: PageFilters = { cycle: 'All', subtype: 'All', sort: 'default' }

describe('filterParam', () => {
  it('writes a shown name lowercase, with + as -plus and a space as -', () => {
    expect(['NG', 'NG+', 'NG++', 'DLC'].map(filterParam)).toEqual(['ng', 'ng-plus', 'ng-plus-plus', 'dlc'])
    expect(filterParam('Log Data')).toBe('log-data')
  })
})

describe('readFilters', () => {
  it('reads each cycle by the name its pill shows, the base cycle as ng', () => {
    expect(['ng', 'ng-plus', 'ng-plus-plus', 'dlc'].map(v => readFilters(`?cycle=${v}`, ALL).cycle)).toEqual(CYCLES)
    expect(readFilters('?cycle=base', ALL).cycle).toBe('All')
  })

  it('reads every subtype and A-Z', () => {
    for (const subtype of SUBTYPES) expect(readFilters(`?subtype=${filterParam(subtype)}`, ALL).subtype).toBe(subtype)
    expect(readFilters('?sort=a-z', ALL).sort).toBe('alphabetical')
  })

  it('reads all three together, in any order, with other names around them', () => {
    expect(readFilters('?ref=x&sort=a-z&subtype=journal&cycle=dlc', ALL))
      .toEqual({ cycle: 'DLC', subtype: 'Journal', sort: 'alphabetical' })
  })

  it('reads anything else as the default', () => {
    for (const search of ['', '?', '?cycle', '?cycle=', '?cycle=NG-Plus', '?cycle=ng+', '?cycle=NG%2B', '?cycle=all',
      '?subtype=Journal', '?subtype=log%20data', '?subtype=log+data', '?sort=A-Z', '?sort=az', '?sort=', '?Cycle=dlc']) {
      expect(readFilters(search, ALL), search).toEqual(DEFAULT)
    }
  })

  it('reads only what the page offers', () => {
    const level: OfferedFilters = { cycles: ['Base', 'NG+'], subtypes: [], sort: false }
    expect(readFilters('?cycle=ng-plus-plus&subtype=journal&sort=a-z', level)).toEqual(DEFAULT)
    expect(readFilters('?cycle=ng-plus', level).cycle).toBe('NG+')
  })

  it('reads the first of a repeated name', () => {
    expect(readFilters('?cycle=dlc&cycle=ng-plus', ALL).cycle).toBe('DLC')
    expect(readFilters('?cycle=bogus&cycle=dlc', ALL).cycle).toBe('All')
  })
})

describe('withFilters', () => {
  it('writes nothing for the default view', () => {
    expect(withFilters('', DEFAULT)).toBe('')
    expect(withFilters('?cycle=dlc&sort=a-z', DEFAULT)).toBe('')
  })

  it('writes cycle, subtype and sort in that order, whatever the address held', () => {
    expect(withFilters('?sort=a-z&cycle=bogus&cycle=dlc', { cycle: 'NG+', subtype: 'Log Data', sort: 'alphabetical' }))
      .toBe('?cycle=ng-plus&subtype=log-data&sort=a-z')
    expect(withFilters('', { ...DEFAULT, cycle: 'Base' })).toBe('?cycle=ng')
  })

  it('keeps other names', () => {
    expect(withFilters('?ref=e2e&cycle=dlc', { ...DEFAULT, sort: 'alphabetical' })).toBe('?ref=e2e&sort=a-z')
    expect(withFilters('?ref=e2e&cycle=dlc', DEFAULT)).toBe('?ref=e2e')
  })

  it('writes what readFilters reads back', () => {
    for (const cycle of ['All', ...CYCLES]) for (const subtype of ['All', ...SUBTYPES]) for (const sort of ['default', 'alphabetical'] as const) {
      const view = { cycle, subtype, sort }
      expect(readFilters(withFilters('', view), ALL)).toEqual(view)
    }
  })
})

describe('writesFilters', () => {
  it('holds for an address that writes the view, other names and order aside', () => {
    expect(writesFilters('', DEFAULT)).toBe(true)
    expect(writesFilters('?ref=e2e', DEFAULT)).toBe(true)
    expect(writesFilters('?sort=a-z&cycle=dlc', { ...DEFAULT, cycle: 'DLC', sort: 'alphabetical' })).toBe(true)
  })

  it('fails for an unknown value, an empty one, a repeat, or a filter the view lacks', () => {
    expect(writesFilters('?cycle=bogus', DEFAULT)).toBe(false)
    expect(writesFilters('?cycle=', DEFAULT)).toBe(false)
    expect(writesFilters('?cycle', DEFAULT)).toBe(false)
    expect(writesFilters('?cycle=dlc&cycle=dlc', { ...DEFAULT, cycle: 'DLC' })).toBe(false)
    expect(writesFilters('?sort=a-z', DEFAULT)).toBe(false)
    expect(writesFilters('', { ...DEFAULT, cycle: 'DLC' })).toBe(false)
  })
})
