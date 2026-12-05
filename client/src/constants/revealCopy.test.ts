import { describe, expect, it } from 'vitest'
import { REVEAL_COPY } from './revealCopy'

describe('REVEAL_COPY.shown', () => {
  it('names the card, ending on one full stop', () => {
    expect(REVEAL_COPY.shown('Red Passion')).toBe('Filter set to All to show Red Passion.')
  })

  it('adds no full stop after a title that ends a sentence itself', () => {
    expect(REVEAL_COPY.shown('Welcome to the Raphael Space Center!')).toBe('Filter set to All to show Welcome to the Raphael Space Center!')
    expect(REVEAL_COPY.shown('Who Are You Guys?')).toBe('Filter set to All to show Who Are You Guys?')
  })
})

describe('REVEAL_COPY.azOff and azOffAndShown', () => {
  it('name the level or section, ending on one full stop', () => {
    expect(REVEAL_COPY.azOff('Xion \u00b7 Safehouse')).toBe('A\u2013Z turned off to show Xion \u00b7 Safehouse.')
    expect(REVEAL_COPY.azOffAndShown('Wasteland')).toBe('A\u2013Z turned off and filter set to All to show Wasteland.')
  })

  it('add no full stop after a name that ends a sentence itself', () => {
    expect(REVEAL_COPY.azOff('Who Are You Guys?')).toBe('A\u2013Z turned off to show Who Are You Guys?')
    expect(REVEAL_COPY.azOffAndShown('Welcome!')).toBe('A\u2013Z turned off and filter set to All to show Welcome!')
  })
})
