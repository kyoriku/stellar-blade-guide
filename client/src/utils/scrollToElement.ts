/**
 * Scroll the window so `el` lands where a link to it does: its scroll-margin-top (the
 * `scroll-anchor` utility, index.css) below the navbar, which html's scroll padding clears.
 */
export function scrollToElement(el: Element) {
  el.scrollIntoView({ block: 'start', behavior: 'instant' });
}

/**
 * Land a level or type page's hash target. A section's first card takes its section along,
 * so the "Level · Location" heading above it, outside the card, stays in view; anything else
 * lands itself. A-Z's one section has no heading, so its first card lands the same either way.
 */
export function scrollToCard(el: Element) {
  const section = el.closest('section[id]');
  scrollToElement(section?.querySelector('article') === el ? section : el);
}
