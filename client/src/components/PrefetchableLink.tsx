import type { MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { usePrefetch } from '../hooks/usePrefetch'
import { useOpenPageClick } from '../hooks/useOpenPageClick'

// Keep in sync with the prefetch functions in hooks/usePrefetch.ts — each
// entry here must map to an existing prefetchQuery call with a matching key.
const PREFETCHABLE_CATEGORIES = ['collectibles', 'upgrades', 'cosmetics'] as const;
type Category = typeof PREFETCHABLE_CATEGORIES[number];

function parsePrefetchTarget(to: string) {
  const withoutSlash = to.startsWith('/') ? to.slice(1) : to;
  const [pathPart, anchor] = withoutSlash.split('#');
  const [category, name, slug] = pathPart.split('/');
  if (!name) return null;
  if ((PREFETCHABLE_CATEGORIES as readonly string[]).includes(category)) {
    return { kind: 'type' as const, category: category as Category, typeName: name, anchor };
  }
  if (category === 'levels') {
    return { kind: 'level' as const, levelName: name, anchor };
  }
  if (category === 'walkthroughs' && slug) {
    return { kind: 'walkthrough' as const, walkthroughType: name, slug, anchor };
  }
  return null;
}

interface Props {
  to: string;
  className?: string;
  children: React.ReactNode;
  onClick?: (e: MouseEvent<HTMLAnchorElement>) => void;
  /** More to warm with a link that leads to a page: the bell adds its comment's thread. */
  onWarm?: () => void;
}

function PrefetchableLink({ to, className, children, onClick, onWarm }: Props) {
  const { prefetchCollectiblesByType, prefetchLevel, prefetchWalkthroughBySlug } = usePrefetch();
  const openPageClick = useOpenPageClick();

  const handleIntent = () => {
    const target = parsePrefetchTarget(to);
    if (!target) return;
    if (target.kind === 'type') void prefetchCollectiblesByType(target.typeName, target.category, target.anchor);
    else if (target.kind === 'level') void prefetchLevel(target.levelName, target.anchor);
    else void prefetchWalkthroughBySlug(target.walkthroughType, target.slug, target.anchor);
    onWarm?.();
  };

  return (
    <Link
      to={to}
      className={className}
      onClick={e => {
        onClick?.(e);
        openPageClick(e, to);
      }}
      onMouseEnter={handleIntent}
      onTouchStart={handleIntent}
      onFocus={handleIntent}
    >
      {children}
    </Link>
  );
}

export default PrefetchableLink;
