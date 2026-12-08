import type { MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import MobileNavLink from './MobileNavLink';
import type { NavSection } from './navSections';

interface MobileAccordionSectionProps {
  section: NavSection;
  isOpen: boolean;
  onToggle: () => void;
  onNavigate: (e: MouseEvent<HTMLAnchorElement>, to: string) => void;
  prefetchItem: (slug: string) => void;
  prefetchIndex: () => void;
}

function MobileAccordionSection({
  section, isOpen, onToggle, onNavigate, prefetchItem, prefetchIndex,
}: MobileAccordionSectionProps) {
  const { icon: Icon, label, basePath, items, itemActiveMatch, mobileMaxH } = section;
  const contentId = `mobile-nav-${label.toLowerCase()}`;

  // Divider is solid, not /50: at half opacity over bg-primary it renders
  // #161d28, 1.12:1 against the drawer — fainter than the user dropdown's
  // equivalent internal divider, which lands at 1.29:1. Solid gray-800 matches
  // that exactly, and the nav's outer border (1.40:1) still reads as heavier.
  return (
    <div className="border-b border-gray-800">
      <button
        onClick={onToggle}
        aria-expanded={isOpen}
        aria-controls={contentId}
        className="w-full flex items-center justify-between px-4 py-4 text-left transition-colors group"
      >
        <div className="flex items-center gap-3">
          <div className="p-2 bg-cyan-400/10 rounded-lg">
            <Icon className="w-5 h-5 text-cyan-400" />
          </div>
          <span className="font-semibold text-white text-base">{label}</span>
        </div>
        <ChevronRight className={`w-5 h-5 text-gray-400 transition-transform duration-200 ${isOpen ? 'rotate-90' : ''}`} />
      </button>
      {/* inert (not visibility) when collapsed: keeps the max-height transition
          while removing the hidden links from tab order and the a11y tree */}
      <div id={contentId} inert={!isOpen} className={`section-content overflow-hidden ${isOpen ? `${mobileMaxH} opacity-100` : 'max-h-0 opacity-0'}`}>
        <div className="space-y-0.5 pb-2 px-2">
          <Link
            to={basePath}
            onClick={e => onNavigate(e, basePath)}
            onMouseEnter={prefetchIndex}
            onTouchStart={prefetchIndex}
            className="block py-3.5 px-8 rounded-lg font-semibold text-[15px] transition-all duration-200 min-h-[52px] flex items-center text-cyan-400 hover:bg-gray-800/40 hover:text-cyan-300 border-l-4 border-cyan-400/30 hover:border-cyan-400 bg-gray-800/20"
          >
            View all {label}
          </Link>
          {items.map((item, index) => (
            <MobileNavLink
              key={item.slug}
              to={`${basePath}/${item.slug}`}
              matchMode={itemActiveMatch}
              onClick={e => onNavigate(e, `${basePath}/${item.slug}`)}
              onMouseEnter={() => prefetchItem(item.slug)}
              onTouchStart={() => prefetchItem(item.slug)}
              indent
              style={{ animation: isOpen ? `slideIn 0.2s ease-out ${index * 0.05}s both` : 'none' }}
            >
              {item.name}
            </MobileNavLink>
          ))}
        </div>
      </div>
    </div>
  );
}

export default MobileAccordionSection;
