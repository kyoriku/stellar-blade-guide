/** Scrolls `box` the least it can to show `el` whole, moving no other scroller and never the page. */
export function scrollIntoBox(box: HTMLElement, el: Element) {
  const top = box.getBoundingClientRect().top + box.clientTop
  const bottom = top + box.clientHeight
  const rect = el.getBoundingClientRect()
  if (rect.top < top) box.scrollTop -= top - rect.top
  else if (rect.bottom > bottom) box.scrollTop += rect.bottom - bottom
}
