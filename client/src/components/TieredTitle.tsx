import { splitTier } from '../utils/starTier'

// A title with its Gear tier set in normal weight after the name. Plain inline text, so it can sit
// in Safari's line clamp, and the text (and every name read from it) is still the whole title.
export default function TieredTitle({ text }: { text: string }) {
  const [name, tier] = splitTier(text)
  return tier ? <>{name}<span className="font-normal">{tier}</span></> : text
}
