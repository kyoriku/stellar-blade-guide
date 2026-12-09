import { describe, it, expect } from 'vitest'
import { adminSearchFor, parseAdminPage } from './adminView'

describe('parseAdminPage', () => {
  it('reads a page written as digits alone', () => {
    expect(parseAdminPage('?page=2')).toBe(2)
    expect(parseAdminPage('?page=1')).toBe(1)
    expect(parseAdminPage('?page=40')).toBe(40)
    expect(parseAdminPage('?x=1&page=3')).toBe(3)
  })

  it('reads anything else as the first page', () => {
    for (const search of ['', '?', '?page', '?page=', '?page=abc', '?page=0', '?page=-2', '?page=02', '?page=2.0',
      '?page=1e3', '?page=%202', '?page=2%20', '?page=+2', '?page=0x10', '?page=٣', '?Page=2']) {
      expect(parseAdminPage(search), search).toBe(1)
    }
  })

  it('reads the first page given twice', () => {
    expect(parseAdminPage('?page=3&page=5')).toBe(3)
  })

  it('reads a page past the highest the server takes as the highest, which the server answers with the last', () => {
    expect(parseAdminPage('?page=2147483647')).toBe(2147483647)
    expect(parseAdminPage('?page=2147483648')).toBe(2147483647)
    expect(parseAdminPage('?page=99999999999999999999999')).toBe(2147483647)
  })
})

describe('adminSearchFor', () => {
  it('writes no query for the first page', () => {
    expect(adminSearchFor(1)).toBe('')
  })

  it('writes the page for any other, which reads back as itself', () => {
    for (const page of [2, 3, 50, 2147483647]) {
      expect(adminSearchFor(page)).toBe(`?page=${page}`)
      expect(parseAdminPage(adminSearchFor(page))).toBe(page)
    }
  })
})
