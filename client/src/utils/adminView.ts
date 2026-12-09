// Which page of the admin list the address names. The page is in the address, so a reload,
// Back and a shared link come back to it; the server answers one past the last with the
// last, and the page then puts that one in the address.

// The highest page the server takes (int4); any page past the last comes back as the last.
const HIGHEST_PAGE = 2 ** 31 - 1

/** The page `?page=N` names: N written as digits alone, from 1. Anything else is page 1. */
export function parseAdminPage(search: string): number {
  const value = new URLSearchParams(search).get('page')
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return 1
  return Math.min(Number(value), HIGHEST_PAGE)
}

/** The address's query for a page: none for the first. */
export function adminSearchFor(page: number): string {
  return page > 1 ? `?page=${page}` : ''
}
