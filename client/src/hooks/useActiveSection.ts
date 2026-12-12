import { useEffect, useReducer } from 'react';
import type { DependencyList } from 'react';
import { bandTop, navbar } from '../utils/navbar';

// Active band: from just below the navbar (bandTop: 80px at the default font size) to the top fifth
// of the viewport, or to 2rem below its top where a fifth ends above that. Jumps land at bar + 1rem
// or 2rem (scroll-anchor), just inside it. rootMargin takes only px or %, so the band is measured
// each time the observer is built.
const measureBand = () => ({
  // From the bar's own top: iOS measures from the visual viewport, which pinch zoom and the keyboard
  // move, while the fixed bar and the observer's root stay in the layout viewport.
  top: bandTop() - (navbar()?.getBoundingClientRect().top ?? 0),
  rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
});

// Whole px from 0 up: a negative top prints as "--20px", which every engine refuses, and Chromium
// already applies a fraction as the next whole pixel.
const wholePx = (top: number) => (Number.isFinite(top) && top > 0 ? Math.ceil(top) : 0);

// 2rem below the band's top: past the md landing (bar + 2rem) by a rem less a pixel, so a landing a
// pixel low still counts.
const shortEdge = (top: number, rem: number) =>
  Math.ceil(wholePx(top) + 2 * (Number.isFinite(rem) && rem > 0 ? rem : 16));

// Below this height a fifth ends above that edge, and below 25rem above the band's top, where WebKit
// and Firefox report nothing.
export function shortBelow(top: number, rem = 16): number {
  return 5 * shortEdge(top, rem);
}

// There the band ends at the edge, as a share of the observer's root: collapsed phone toolbars
// grow it past clientHeight, moving a share's edge in proportion and a px edge by the full toolbar.
export function bandRootMargin(top: number, height = Infinity, rem = 16): string {
  // Under 1px, edge / 0 prints "Infinity%", which every engine refuses.
  const whole = Math.floor(height);
  const bottom = whole >= 1 && height < shortBelow(top, rem)
    ? `${(100 * shortEdge(top, rem)) / whole - 100}%`
    : '-80%';
  return `${-wholePx(top)}px 0px ${bottom} 0px`;
}

// Once per page load: a browser that refuses every observer would otherwise report on every page.
let refusalReported = false;

// A band that touches no element sits in the gap between these two: '' below the last.
interface Gap {
  above: string;
  below: string;
}

// The light after an id, as it is, or after a gap: a light on either element beside it stays, as
// past a section's end or back up past its top, and any other, left from far away by a Back or a
// jump, moves to the element above.
export function nextLight(lit: string, next: string | Gap): string {
  if (typeof next === 'string') return next;
  return lit !== '' && lit === next.below ? lit : next.above;
}

// The element the band is on: the last whose top has reached the band's lower edge, a tie
// going to the later, inner one (an A-Z card over its wrapper). '' while the band is above
// them all. Unrendered elements don't count. While the band touches none of them, edges
// counting as the observer counts them, also the gap it sits in.
export function bandPlace(elements: Element[], top: number, bottom: number): { at: string; gap: Gap | null } {
  let at = '';
  let atTop = -Infinity;
  let below = '';
  let belowTop = Infinity;
  let touches = false;
  for (const el of elements) {
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.top <= bottom && rect.bottom >= top) touches = true;
    if (rect.top < bottom) {
      if (rect.top >= atTop) {
        at = el.id;
        atTop = rect.top;
      }
    } else if (rect.top <= belowTop) {
      below = el.id;
      belowTop = rect.top;
    }
  }
  return { at, gap: touches ? null : { above: at, below } };
}

/**
 * Scroll-spy: tracks which section is in the active band while scrolling.
 * Accepts multiple selectors observed in array order so call sites that
 * conditionally watch extra elements (CollectibleTypeDetailPage in A-Z mode)
 * keep their exact observation order. `deps` is passed through as the
 * re-observe trigger — supply whatever signals the observed DOM was rebuilt;
 * selectors are deliberately not part of it (call sites whose selectors
 * change already include the driving value, e.g. sortMode).
 */
export function useActiveSection(
  selectors: string | readonly string[],
  deps: DependencyList
): [string, (id: string) => void] {
  // A reducer, so a clear always applies (utils/setTo.ts): the level and type pages also clear
  // it during render on a navigation. A gap is judged against the light as it stands, a call
  // site's included.
  const [activeSection, setActiveSection] = useReducer(nextLight, '');

  useEffect(() => {
    const list = typeof selectors === 'string' ? [selectors] : selectors;
    const elements = list.flatMap((sel) => Array.from(document.querySelectorAll(sel)));

    let firstBatch = true;
    const onEntries: IntersectionObserverCallback = (entries) => {
      let inBand = false;
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          setActiveSection(entry.target.id);
          inBand = true;
        }
      });
      if (!inBand) {
        const bounds = entries[0]?.rootBounds;
        const { at, gap } = bandPlace(elements, bounds?.top ?? 0, bounds?.bottom ?? window.innerHeight * 0.2);
        // Above the first element nothing is lit, however the reader got there. Below it,
        // the first batch, which reports every element, puts a light left from before a
        // filter or sort where the band is.
        if (at === '' || firstBatch) setActiveSection(at);
        // A band left wholly in a gap keeps a light beside it (nextLight).
        else if (gap) setActiveSection(gap);
      }
      firstBatch = false;
    };

    let short: MediaQueryList | undefined;
    let shortAt = 0;
    let observer: IntersectionObserver | undefined;
    let built = '';
    // Built again only for a new band. A new observer's first batch puts the light where the band
    // is, as after a filter.
    const build = () => {
      const band = measureBand();
      // In px: a media query's rem is the browser's default size, not the root's. So the query is
      // remade when the root's font size moves the threshold, or it would cross at the old height.
      const at = shortBelow(band.top, band.rem);
      if (!short || at !== shortAt) {
        short?.removeEventListener('change', onCross);
        shortAt = at;
        short = window.matchMedia(`(height < ${at}px)`);
        short.addEventListener('change', onCross);
      }
      // A short band only while the query matches, when the resize listener keeps it current.
      // Inside a resize WebKit can still read the old matches, so bandRootMargin checks the height
      // too. clientHeight: innerHeight counts a classic scrollbar and on iOS follows pinch zoom,
      // which the observer's root doesn't. With Safari's toolbars collapsed the root outgrows
      // clientHeight, so the band ends lower in proportion, never higher.
      const height = short.matches ? document.documentElement.clientHeight : Infinity;
      const rootMargin = bandRootMargin(band.top, height, band.rem);
      if (rootMargin === built) return;
      built = rootMargin;
      observer?.disconnect();
      observer = undefined;
      firstBatch = true;
      let io: IntersectionObserver;
      try {
        io = new IntersectionObserver(onEntries, { root: null, rootMargin, threshold: 0 });
      } catch (error) {
        // A browser that refuses the observer costs the highlight, not the page.
        setActiveSection('');
        if (!refusalReported) {
          refusalReported = true;
          reportError(error);
        }
        return;
      }
      observer = io;
      elements.forEach((el) => io.observe(el));
    };

    // A fifth follows the height by itself, so only a short window listens for resizes. The change
    // listener stays on while short too: iOS can skip a resize while a page loads.
    const onCross = () => {
      build();
      if (short?.matches) window.addEventListener('resize', onCross);
      else window.removeEventListener('resize', onCross);
    };
    onCross();

    return () => {
      short?.removeEventListener('change', onCross);
      window.removeEventListener('resize', onCross);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return [activeSection, setActiveSection];
}
