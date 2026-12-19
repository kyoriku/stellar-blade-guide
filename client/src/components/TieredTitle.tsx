import { splitTier } from '../utils/starTier'

// A title with its Gear tier set in normal weight after the name: the filled stars in the title's own
// colour, the hollow ones in the muted text colour. Plain inline text, so it can sit in Safari's line
// clamp, and the text (and every name read from it) is still the whole title.
export default function TieredTitle({ text }: { text: string }) {
  const [name, filled, hollow] = splitTier(text)
  if (!filled && !hollow) return text
  return (
    <>
      {name}
      {filled && <span className="font-normal">{filled}</span>}
      {hollow && <span className="font-normal text-gray-400">{hollow}</span>}
    </>
  )
}
