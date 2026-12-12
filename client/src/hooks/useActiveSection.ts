import { useEffect, useReducer } from 'react';
import type { DependencyList } from 'react';
import { setTo } from '../utils/setTo';
import { bandTop, navbar } from '../utils/navbar';

// Active band: from just below the navbar (bandTop: 80px at the default font size) to the top fifth
// of the viewport. Jumps land at bar + 1rem or 2rem (scroll-anchor), just inside it. rootMargin takes
// only px or %, so the band is measured each time the observer is built.
const observerOptions = (): IntersectionObserverInit => ({
  root: null,
  // From the bar's own top: iOS measures from the visual viewport, which pinch zoom and the keyboard
  // move, while the fixed bar and the observer's root stay in the layout viewport.
  rootMargin: bandRootMargin(bandTop() - (navbar()?.getBoundingClientRect().top ?? 0)),
  threshold: 0,
});

// Whole px from 0 up: a negative top prints as "--20px", which every engine refuses, and Chromium
// already applies a fraction as the next whole pixel.
export function bandRootMargin(top: number): string {
  const px = Number.isFinite(top) && top > 0 ? Math.ceil(top) : 0;
  return `${-px}px 0px -80% 0px`;
}

// Once per page load: a browser that refuses every observer would otherwise report on every page.
let refusalReported = false;

// The element the band is on: the last whose top has reached the band's lower edge, a tie
// going to the later, inner one (an A-Z card over its wrapper). '' while the band is above
// them all. Unrendered elements don't count.
function idAtBand(elements: Element[], lowerEdge: number): string {
  let found = '';
  let foundTop = -Infinity;
  for (const el of elements) {
    const { top, height } = el.getBoundingClientRect();
    if (height > 0 && top < lowerEdge && top >= foundTop) {
      found = el.id;
      foundTop = top;
    }
  }
  return found;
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
  // it during render on a navigation.
  const [activeSection, setActiveSection] = useReducer(setTo<string>, '');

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
        const lowerEdge = entries[0]?.rootBounds?.bottom ?? window.innerHeight * 0.2;
        const here = idAtBand(elements, lowerEdge);
        // Above the first element nothing is lit, however the reader got there. Below it,
        // the first batch, which reports every element, puts a light left from before a
        // filter or sort where the band is.
        if (here === '' || firstBatch) setActiveSection(here);
      }
      firstBatch = false;
    };

    let observer: IntersectionObserver;
    try {
      observer = new IntersectionObserver(onEntries, observerOptions());
    } catch (error) {
      // A browser that refuses the observer costs the highlight, not the page.
      setActiveSection('');
      if (!refusalReported) {
        refusalReported = true;
        reportError(error);
      }
      return;
    }

    elements.forEach((el) => observer.observe(el));

    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return [activeSection, setActiveSection];
}
