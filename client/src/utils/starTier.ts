// A Gear tier as the game's equipment screen shows it: three slots, filled (U+2605) then hollow (U+2606).
const TIER_RUN = /[\u2605\u2606]+$/

/** The title before its trailing run of stars, and the run ('' when there is none). */
export function splitTier(title: string): [string, string] {
  const run = TIER_RUN.exec(title)?.[0] ?? ''
  return [title.slice(0, title.length - run.length), run]
}

/** A title to sort by, hollow stars dropped: A–Z lists a gear's tiers from one star to three. */
export function tierSortKey(title: string): string {
  return title.replace(/\u2606/g, '')
}
