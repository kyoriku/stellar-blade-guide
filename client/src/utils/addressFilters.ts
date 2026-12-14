// The filters a level or type page shows live in its address's query, so Back, Forward, a reload
// and a shared link bring them back; the default view writes none. Each value is the name readers
// see, lowercased: NG is ng, NG+ ng-plus, Log Data log-data.

import { cycleLabel } from '../constants/cycleLabels'

export type SortMode = 'default' | 'alphabetical'

export interface PageFilters {
  cycle: string
  subtype: string
  sort: SortMode
}

// What a page offers: the cycles its pills show (none without pills), the subtypes its select
// shows (none without one), and whether it has A-Z.
export interface OfferedFilters {
  cycles: readonly string[]
  subtypes: readonly string[]
  sort: boolean
}

const NAMES = ['cycle', 'subtype', 'sort'] as const

/** How a shown name is written in the address: lowercase, + as -plus, a space as -. */
export function filterParam(name: string): string {
  return name.toLowerCase().replaceAll('+', '-plus').replaceAll(' ', '-')
}

/** The view the address asks for, of what the page offers; anything else is the default. The first of a repeated name counts. */
export function readFilters(search: string, offered: OfferedFilters): PageFilters {
  const query = new URLSearchParams(search)
  const cycle = query.get('cycle')
  const subtype = query.get('subtype')
  return {
    cycle: offered.cycles.find(c => filterParam(cycleLabel(c)) === cycle) ?? 'All',
    subtype: offered.subtypes.find(s => filterParam(s) === subtype) ?? 'All',
    sort: offered.sort && query.get('sort') === 'a-z' ? 'alphabetical' : 'default',
  }
}

/** `search` with the filter names written for `view`, in a fixed order and none for the default view; other names stay. */
export function withFilters(search: string, view: PageFilters): string {
  const query = new URLSearchParams(search)
  for (const name of NAMES) query.delete(name)
  if (view.cycle !== 'All') query.append('cycle', filterParam(cycleLabel(view.cycle)))
  if (view.subtype !== 'All') query.append('subtype', filterParam(view.subtype))
  if (view.sort === 'alphabetical') query.append('sort', 'a-z')
  const text = query.toString()
  return text ? `?${text}` : ''
}

/** Whether `search` writes `view` exactly: each filter name once, as withFilters writes it, or not at all for the default. */
export function writesFilters(search: string, view: PageFilters): boolean {
  const query = new URLSearchParams(search)
  const want = new URLSearchParams(withFilters('', view))
  return NAMES.every(name => {
    const has = query.getAll(name)
    const wanted = want.getAll(name)
    return has.length === wanted.length && has.every((value, i) => value === wanted[i])
  })
}
