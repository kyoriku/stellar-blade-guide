import { useCallback, useEffect, useReducer, useRef, type DependencyList } from 'react';
import { navbar } from '../utils/navbar';
import { setTo } from '../utils/setTo';

// An observed element: its id, its top on the page, and the gap a jump leaves above it below the
// navbar (its scroll-margin-top).
export interface Mark {
  id: string;
  top: number;
  gap: number;
}

// Where the reader is, on the page's own scale and from the layout viewport, which pinch zoom
// doesn't move: its top, the navbar's bottom, a fifth of the way down, and whether it has reached
// the page's end.
export interface View {
  top: number;
  navBottom: number;
  fifth: number;
  atEnd: boolean;
}

// What the Contents lights: the last element whose top has reached its line, the lower of where a
// jump lands it and a fifth of the way down the window; nothing above the first; the last at the
// page's end. A pixel's grace for a jump's rounding.
export function litId(marks: readonly Mark[], view: View): string {
  if (view.atEnd && marks.length > 0) return marks[marks.length - 1].id;
  let lit = '';
  for (const mark of marks) {
    if (mark.top <= Math.max(view.navBottom + mark.gap, view.fifth) + 1) lit = mark.id;
  }
  return lit;
}

// Measured against the page's own box, so a pinch zoom's offset cancels out: the fixed navbar sits
// at the layout viewport's top. With Safari's toolbars collapsed the window outgrows clientHeight.
function readView(): View {
  const root = document.documentElement;
  const origin = root.getBoundingClientRect().top;
  const bar = navbar()?.getBoundingClientRect();
  const top = bar ? bar.top - origin : window.scrollY;
  const height = root.clientHeight;
  return {
    top,
    navBottom: bar ? bar.bottom - origin : top,
    fifth: top + height / 5,
    atEnd: top > 0 && top + Math.max(height, window.innerHeight) >= root.scrollHeight - 1,
  };
}

// Unrendered elements don't count.
function measure(elements: readonly Element[]): Mark[] {
  const origin = document.documentElement.getBoundingClientRect().top;
  return elements.flatMap((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return [];
    return [{ id: el.id, top: rect.top - origin, gap: parseFloat(getComputedStyle(el).scrollMarginTop) || 0 }];
  });
}

/**
 * The Contents highlight. Watches the elements the selectors find, in page order, and lights one
 * per frame of scrolling; their places are measured again when the content or the window changes
 * size. `deps` says when the list was rebuilt. Returns the light, a setter for a page clearing it
 * on a navigation, and `holdLight`, for a Contents click: its entry stays lit until the page moves
 * from where the jump left it, even where the page can't bring it up to the line.
 */
export function useActiveSection(
  selectors: string | readonly string[],
  deps: DependencyList
): [string, (id: string) => void, (id: string) => void] {
  // A reducer, so a clear always applies (utils/setTo.ts): the level and type pages also clear
  // it during render on a navigation.
  const [activeSection, setActiveSection] = useReducer(setTo<string>, '');
  const marks = useRef<Mark[]>([]);
  const held = useRef<{ id: string; at: number | null } | null>(null);
  const frame = useRef(0);

  const update = useCallback(() => {
    frame.current = 0;
    const view = readView();
    const hold = held.current;
    if (hold) {
      hold.at ??= view.top;
      if (Math.abs(view.top - hold.at) <= 1) return setActiveSection(hold.id);
      held.current = null;
    }
    setActiveSection(litId(marks.current, view));
  }, []);
  const schedule = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(update);
  }, [update]);

  useEffect(() => {
    const elements = Array.from(document.querySelectorAll(typeof selectors === 'string' ? selectors : selectors.join(', ')));
    const remeasure = () => {
      marks.current = measure(elements);
      schedule();
    };
    held.current = null;
    remeasure();
    const sizes = new ResizeObserver(remeasure);
    sizes.observe(document.documentElement);
    elements.forEach((el) => sizes.observe(el));
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', remeasure);
    return () => {
      sizes.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', remeasure);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const holdLight = useCallback((id: string) => {
    // Only an element it watches: a link to anything else leaves the light to the page.
    if (!marks.current.some((mark) => mark.id === id)) return;
    held.current = { id, at: null };
    setActiveSection(id);
    schedule();
  }, [schedule]);

  return [activeSection, setActiveSection, holdLight];
}
