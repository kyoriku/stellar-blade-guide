// The fixed navbar is 4rem and a border, so its height follows the reader's default font size.
// It is the page's first nav: RootLayout renders it before the page.
export function navbar(): HTMLElement | null {
  return document.querySelector('nav')
}

// Where the bar ends, from the window's top edge.
export function navbarBottom(): number {
  return navbar()?.getBoundingClientRect().bottom ?? 0
}

// The top of the band the Contents highlight and the scroll memory read: just above where a phone's
// jump lands (scroll-anchor's bar + 1rem), so 80px at the default font size.
export function bandTop(): number {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  return navbarBottom() + rem - 1
}
