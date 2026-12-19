// Accents come off Latin letters (é becomes e) and nothing else changes, so a Greek letter
// keeps its tonos. _strip_latin_accents in server/app/services/search.py is its twin.
function stripLatinAccents(text: string): string {
  return text
    .replace(/\P{ASCII}/gu, (ch) => {
      const parts = ch.normalize('NFD')
      return /^[a-z][\u0300-\u036f]+$/.test(parts) ? parts[0] : ch
    })
    .replace(/([a-z])[\u0300-\u036f]+/g, '$1')
}

export function slugifyTitle(title: string): string {
  return stripLatinAccents(title.toLowerCase())
    // A tier's hollow slots go, so a one-star gear keeps the id it had: gold-gear-1.
    .replace(/\u2606/g, "")
    .replace(/★+/g, (m) => ` ${m.length} `)
    .replace(/'/g, "")
    .replace(/[^a-z0-9\u0370-\u03ff]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

// Suffix assignment (-1, -2, \u2026) is positional: collectibles that share a base
// slug are numbered in array iteration order. Callers must pass them in the
// same order used when generating the anchors (i.e. server-returned order).
export function buildSlugMap(
  collectibles: { id: number; title: string }[],
): Map<number, string> {
  // Maps, since a plain object already holds a "constructor".
  const slugCounts = new Map<string, number>();
  for (const c of collectibles) {
    const base = slugifyTitle(c.title);
    slugCounts.set(base, (slugCounts.get(base) ?? 0) + 1);
  }
  const slugUsed = new Map<string, number>();
  const map = new Map<number, string>();
  for (const c of collectibles) {
    const base = slugifyTitle(c.title);
    if ((slugCounts.get(base) ?? 0) > 1) {
      const n = (slugUsed.get(base) ?? 0) + 1;
      slugUsed.set(base, n);
      map.set(c.id, `${base}-${n}`);
    } else {
      map.set(c.id, base);
    }
  }
  return map;
}

// A walkthrough section's id on its page: a titled section's slug, an untitled one's
// section-{order}. Search links straight to sections, so _section_anchor in
// server/app/services/search.py mirrors this; slugify.test.ts and the server's
// test_slugify.py pin the same cases.
export function slugifySection(title: string): string {
  return title.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

export function sectionAnchor(section: { section_title?: string; order: number }): string {
  return section.section_title ? slugifySection(section.section_title) : `section-${section.order}`
}

// A level or location section's id (a type page passes "level-location"): spaces to
// hyphens, parentheses and apostrophes dropped. slugify_place in
// server/scripts/db/page_anchors.py is its twin (tests/test_page_anchors.py).
export function slugifyPlace(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '-').replace(/[()'\u2019]/g, '')
}
