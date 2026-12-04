import { useLayoutEffect, useRef } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router-dom';
import { restoredFor } from '../hooks/useScrollMemory';

function ScrollToTop() {
  const location = useLocation();
  const { pathname, hash } = location;
  const navigationType = useNavigationType();
  // The address last decided on: only a change of page or hash can scroll.
  const seen = useRef<{ pathname: string; hash: string } | null>(null);

  useLayoutEffect(() => {
    const last = seen.current;
    seen.current = { pathname, hash };
    if (last && last.pathname === pathname && last.hash === hash) return;
    // A replace on the page already open keeps the reader's place: a search pick of the page
    // itself, after Back to top, only drops the hash the router still held.
    if (last?.pathname === pathname && navigationType === NavigationType.Replace) return;
    // A link to another page opens at its top, hash or not; useHashJump then lands on the hash.
    const newPage = last !== null && last.pathname !== pathname && navigationType !== NavigationType.Pop;
    // A load whose entry has a saved place starts at the top too, ending Firefox's own restore,
    // and the scroll memory takes it there once the content is on screen.
    const restoring = last === null && restoredFor(location, navigationType);
    if (!hash || newPage || restoring) window.scrollTo(0, 0);
  }, [location, pathname, hash, navigationType]);

  return null;
}

export default ScrollToTop;
