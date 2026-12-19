// A Gear tier: the game's equipment screen shows three slots with the unearned ones muted, and a title
// writes each muted slot as U+2606 after the filled U+2605 ones, so the tier is carried in the text.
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
