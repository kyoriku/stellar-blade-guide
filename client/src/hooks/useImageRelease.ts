import { useLayoutEffect, type RefObject } from 'react';

// On a touch screen a gallery image more than 2.5 screens above or below the window lets go of
// its file (src and srcset removed), so iOS can free the decoded bitmap, and takes it back as it
// comes within range: a long page with every image decoded killed iPhone tabs on a pinch zoom.
// A desktop keeps every image, as before. Its box is the tile's, so nothing moves.
export const KEEP_MARGIN = '250% 0px';
export const RELEASE_MEDIA = '(pointer: coarse)';

export interface ImageFiles {
  src: string;
  srcset: string;
}

// Every gallery image on the page, with its files.
const mounted = new Map<HTMLImageElement, ImageFiles>();
let observer: IntersectionObserver | null = null;
let touch: MediaQueryList | null | undefined;

function attach(img: HTMLImageElement, files: ImageFiles) {
  // srcset before src: WebKit starts a load on each change, and src alone would fetch the fallback.
  if (img.getAttribute('srcset') !== files.srcset) img.setAttribute('srcset', files.srcset);
  if (img.getAttribute('src') !== files.src) img.setAttribute('src', files.src);
  img.removeAttribute('data-released');
}

function release(img: HTMLImageElement) {
  if (img.hasAttribute('data-released')) return;
  // Hides the alt text an img with no file draws (index.css).
  img.setAttribute('data-released', '');
  // src before srcset, so the fallback is never the one picked meanwhile.
  img.removeAttribute('src');
  img.removeAttribute('srcset');
}

function onEntries(entries: IntersectionObserverEntry[]) {
  for (const entry of entries) {
    const img = entry.target as HTMLImageElement;
    const files = mounted.get(img);
    if (!files) continue;
    if (entry.isIntersecting) attach(img, files);
    else release(img);
  }
}

function startWatching() {
  observer = new IntersectionObserver(onEntries, { rootMargin: KEEP_MARGIN });
  mounted.forEach((_, img) => observer!.observe(img));
}

function stopWatching() {
  observer?.disconnect();
  observer = null;
  mounted.forEach((files, img) => attach(img, files));
}

// The observer while the primary pointer is coarse, else null. Read once, then kept in step.
function currentObserver(): IntersectionObserver | null {
  if (touch === undefined) {
    touch = typeof IntersectionObserver === 'function' && typeof window.matchMedia === 'function'
      ? window.matchMedia(RELEASE_MEDIA)
      : null;
    touch?.addEventListener('change', e => (e.matches ? startWatching() : stopWatching()));
    if (touch?.matches) startWatching();
  }
  return observer;
}

/**
 * Gives a gallery's images their files, in document order under `root`, and on a touch screen
 * takes them away while far off screen. `files` must keep one identity while its images do.
 */
export function useImageRelease(root: RefObject<HTMLElement | null>, files: readonly ImageFiles[]) {
  useLayoutEffect(() => {
    const imgs = Array.from(root.current?.querySelectorAll('img') ?? []);
    const watching = currentObserver();
    imgs.forEach((img, i) => {
      const own = files[i];
      if (!own) return;
      mounted.set(img, own);
      // A released image waits for the observer's first answer, so one far off starts no load.
      if (!img.hasAttribute('data-released')) attach(img, own);
      watching?.observe(img);
    });
    return () => imgs.forEach(img => {
      mounted.delete(img);
      observer?.unobserve(img);
    });
  }, [root, files]);
}
