// A Gear tier as the game's equipment screen shows it: three slots, filled (U+2605) then hollow (U+2606).
const TIER = /(\u2605*)(\u2606*)$/

/** The title before its tier, then the tier's filled stars and its hollow ones ('' where there are none). */
export function splitTier(title: string): [string, string, string] {
  const m = TIER.exec(title)
  const filled = m?.[1] ?? ''
  const hollow = m?.[2] ?? ''
  return [title.slice(0, title.length - filled.length - hollow.length), filled, hollow]
}

/** A title to sort by, hollow stars dropped: A–Z lists a gear's tiers from one star to three. */
export function tierSortKey(title: string): string {
  return title.replace(/\u2606/g, '')
}
