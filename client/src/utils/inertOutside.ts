// Makes everything in the app's root inert but the given elements and their ancestors, as a modal
// dialog does to the page behind it: no Tab stop, no press, nothing a screen reader walks to. The
// returned function gives each element it took back the inert state it had, or the one its owner
// has set since (a closed drawer is inert through its own prop). Toasts render outside the root, so
// they stay reachable.
export function inertOutside(keep: (Element | null)[]): () => void {
  const root = document.getElementById('root')
  const kept = keep.filter((el): el is Element => !!el && !!root?.contains(el) && el !== root)
  if (!root || !kept.length) return () => {}

  // The kept elements and their ancestors below the root stay live; the siblings of each go inert.
  const path = new Set<Element>()
  for (const el of kept) for (let n: Element | null = el; n && n !== root; n = n.parentElement) path.add(n)
  const parents = new Set([...path].map(n => n.parentElement!))

  // Each element taken, with the state to give back.
  const taken = new Map<Element, boolean>()
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList') {
        // A sibling added while open, such as a section that loads late.
        for (const node of record.addedNodes) if (node instanceof Element) take(node)
      } else {
        // Its owner changed it: that is the state to give back, and it stays inert meanwhile.
        const el = record.target as Element
        taken.set(el, el.hasAttribute('inert'))
        el.setAttribute('inert', '')
      }
    }
    // The records the writes above made.
    observer.takeRecords()
  })
  const take = (el: Element) => {
    if (path.has(el) || taken.has(el)) return
    taken.set(el, el.hasAttribute('inert'))
    el.setAttribute('inert', '')
    observer.observe(el, { attributes: true, attributeFilter: ['inert'] })
  }
  for (const parent of parents) {
    for (const child of parent.children) take(child)
    observer.observe(parent, { childList: true })
  }

  return () => {
    observer.disconnect()
    for (const [el, wasInert] of taken) if (!wasInert) el.removeAttribute('inert')
  }
}
