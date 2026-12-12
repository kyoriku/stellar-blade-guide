import { useEffect, useReducer, useRef, useState, useMemo, useCallback } from 'react'
import { useParams, Link, NavigationType, useLocation, useNavigationType, type Location } from 'react-router-dom'
import { useCollectiblesByType } from '../hooks/useCollectibles'
import QueryError from '../components/QueryError'
import PageLightbox from '../components/PageLightbox'
import TableOfContents from '../components/TableOfContents'
import CollectibleSection from '../components/CollectibleSection'
import ErrorPage from './ErrorPage'
import TableOfContentsSkeleton from '../components/TableOfContentsSkeleton'
import CollectibleSectionSkeleton from '../components/CollectibleSectionSkeleton'
import { COLLECTIBLES, UPGRADES, COSMETICS } from '../constants/navigation'
import { COLLECTIBLE_IMAGES, UPGRADE_IMAGES, COSMETIC_IMAGES } from '../constants/categoryImages'
import { ArrowLeft, ChevronDown } from 'lucide-react'
import { usePrefetch } from '../hooks/usePrefetch'
import { slugifyTitle } from '../utils/slugify'
import { typeCardIds, typeLevelId, typePlaceName, typePriorityId, typeSectionId } from '../utils/pageAnchors'
import { ogImageUrl } from '../utils/image'
import { scrollToCard } from '../utils/scrollToElement'
import { hashTarget } from '../utils/hashTarget'
import { useProgress } from '../hooks/useProgress'
import { useHandClearTip } from '../hooks/useHandClearTip'
import { useActiveSection } from '../hooks/useActiveSection'
import { useHashJump } from '../hooks/useHashJump'
import { useOpeningHash } from '../hooks/useOpeningHash'
import { usePageLightbox, typePageGalleries } from '../hooks/usePageLightbox'
import { usePageReady, useLateContent, PROGRESS_WAIT_MS } from '../hooks/useScrollMemory'
import SEO from '../components/SEO';
import StructuredData from '../components/StructuredData';
import { SECTION_LABELS } from '../constants/sections'
import CommentSection from '../components/comments/CommentSection'
import FloatingTOC from '../components/FloatingTOC'
import BackToTop from '../components/BackToTop'
import MobileBackToTop from '../components/MobileBackToTop'
import { TYPE_DESCRIPTIONS } from '../constants/typeDescriptions'
import { TYPE_SEO, isTypeSlug } from '../constants/typeSeo'
import { descriptionPlainText } from '../utils/descriptionText'
import { cycleLabel } from '../constants/cycleLabels'
import { offeredFilters, readFilters, rememberFilters, revealFilters, revealPlace, type PageFilters, type SortMode } from '../utils/entryFilters'
import { setTo } from '../utils/setTo'
import { REVEAL_COPY } from '../constants/revealCopy'
import { awaitingData } from '../utils/queryState'

// A selected pill or an on toggle. Forced colours replace its tint, so there it gets a
// 2px Highlight border, with a pixel less padding so its size doesn't change (the
// Progress page's cycle pills do the same).
const PILL_SELECTED = 'bg-cyan-500/20 border-cyan-500/50 text-cyan-400 forced-colors:border-2 forced-colors:border-[Highlight] forced-colors:px-2.75 forced-colors:py-1.25'

// Display order AND allowlist: a subtype missing here (or spelled differently
// than the DB value) silently never appears as a filter option.
const SUBTYPE_ORDER = [
  'Log Data', 'Journal', 'Messages', 'Announcements', 'Series', 'Books', 'Information', 'Promotions', 'Prayers', 
] as const;

// The category comes from the route (App.tsx), never the address, whose spelling can differ.
function CollectibleTypeDetailPage({ category }: { category: 'collectibles' | 'upgrades' | 'cosmetics' }) {
  const { typeName } = useParams<{ typeName: string }>();
  const location = useLocation();
  const navigationType = useNavigationType();

  // Validate type exists
  const collectibleTypes = COLLECTIBLES.map(c => c.slug);
  const upgradeTypes = UPGRADES.map(u => u.slug);
  const cosmeticTypes = COSMETICS.map(c => c.slug);

  const validTypes = category === 'upgrades' ? upgradeTypes
    : category === 'cosmetics' ? cosmeticTypes
      : collectibleTypes;

  const isValidType = validTypes.some(type =>
    type.toLowerCase().replace(/\s+/g, '-') === typeName
  );

  // Pass category to hook
  const typeQuery = useCollectiblesByType(typeName!, category, isValidType);
  const { data: levelData = [], isError, error, refetch } = typeQuery;

  // A reload, or Back or Forward from another page, opens on the filters this entry showed.
  // Reducers, so a control always applies (utils/setTo.ts).
  const [cycleFilter, setCycleFilter] = useReducer(setTo<string>, location, l => readFilters(l.state, l.pathname).cycle);
  const [subtypeFilter, setSubtypeFilter] = useReducer(setTo<string>, location, l => readFilters(l.state, l.pathname).subtype);
  const [sortMode, setSortMode] = useReducer(setTo<SortMode>, location, l => readFilters(l.state, l.pathname).sort);
  const { prefetchCollectiblesByType } = usePrefetch()
  const { isCompleted, isToggling, toggle, completedIds, isLoading: progressLoading } = useProgress()
  // Manage progress names a type by its slug, which this page's URL already is.
  const navTypes: readonly { slug: string; name: string }[] = category === 'upgrades' ? UPGRADES
    : category === 'cosmetics' ? COSMETICS
      : COLLECTIBLES
  const tipType = navTypes.find(type => type.slug === typeName)
  const noteToggle = useHandClearTip(tipType ? `type:${tipType.slug}` : null, tipType?.name ?? '')
  // Stable like toggle itself, so memo(CollectibleSection) still bails out.
  const toggleProgress = useCallback((id: number) => {
    const found = toggle(id)
    if (found !== undefined) noteToggle(id, found)
  }, [toggle, noteToggle])

  // Find current and next type - use the appropriate array based on category
  const typeArray = category === 'upgrades' ? upgradeTypes
    : category === 'cosmetics' ? cosmeticTypes
      : collectibleTypes;

  const currentIndex = typeArray.findIndex(type => type === typeName);
  const nextType = currentIndex >= 0 && currentIndex < typeArray.length - 1
    ? typeArray[currentIndex + 1]
    : null;
  const previousType = currentIndex > 0 ? typeArray[currentIndex - 1] : null;

  // Get unique cycles from the data
  const availableCycles = useMemo(() => {
    const cycleOrder = ['Base', 'NG+', 'NG++', 'DLC'];
    const cycles = new Set<string>();
    levelData.forEach(level =>
      level.locations.forEach(loc =>
        loc.collectibles.forEach(c => cycles.add(c.cycle))
      )
    );
    return cycleOrder.filter(c => cycles.has(c));
  }, [levelData]);

  const showCycleFilter = availableCycles.length > 1;
  const showSubtypeFilter = typeName === 'documents';

  // The subtypes the page holds, whatever its filters show.
  const pageSubtypes = useMemo(() => {
    const held = new Set(levelData.flatMap(level => level.locations.flatMap(loc => loc.collectibles.map(c => c.subtype))));
    return SUBTYPE_ORDER.filter(s => held.has(s));
  }, [levelData]);

  // Filter data by cycle
  const filteredLevelData = useMemo(() => {
    if (cycleFilter === 'All') return levelData;

    return levelData
      .map(level => ({
        ...level,
        locations: level.locations
          .map(loc => ({
            ...loc,
            collectibles: loc.collectibles.filter(c => c.cycle === cycleFilter)
          }))
          .filter(loc => loc.collectibles.length > 0)
      }))
      .filter(level => level.locations.length > 0);
  }, [levelData, cycleFilter]);

  // Count collectibles per subtype from cycle-filtered data (Documents only).
  // Quantity-weighted, the site-wide unit (identical to entry counts here in
  // practice — every document has quantity 1).
  const subtypeCounts = useMemo(() => {
    if (!showSubtypeFilter) return { counts: new Map<string, number>(), total: 0 };
    const counts = new Map<string, number>();
    let total = 0;
    filteredLevelData.forEach(level =>
      level.locations.forEach(loc =>
        loc.collectibles.forEach(c => {
          const qty = c.quantity || 1;
          total += qty;
          if (c.subtype) counts.set(c.subtype, (counts.get(c.subtype) ?? 0) + qty);
        })
      )
    );
    return { counts, total };
  }, [filteredLevelData, showSubtypeFilter]);

  // Filter data by subtype (Documents only)
  const filteredBySubtype = useMemo(() => {
    if (!showSubtypeFilter || subtypeFilter === 'All') return filteredLevelData;
    return filteredLevelData
      .map(level => ({
        ...level,
        locations: level.locations
          .map(loc => ({
            ...loc,
            collectibles: loc.collectibles.filter(c => c.subtype === subtypeFilter)
          }))
          .filter(loc => loc.collectibles.length > 0)
      }))
      .filter(level => level.locations.length > 0);
  }, [filteredLevelData, subtypeFilter, showSubtypeFilter]);

  // Duplicate titles are numbered over the whole page, as search and usePrefetch number
  // them, so a card keeps its id under every filter.
  const slugMap = useMemo(() => typeCardIds(levelData), [levelData]);
  const cardsBySlug = useMemo(() => new Map(
    levelData.flatMap(level => level.locations.flatMap(loc => loc.collectibles)).map(c => [slugMap.get(c.id)!, c])
  ), [levelData, slugMap]);

  // Sort data alphabetically (wraps filtered data in a fake single-level structure)
  const sortedLevelData = useMemo(() => {
    const dataWithSlugs = filteredBySubtype.map(level => ({
      ...level,
      locations: level.locations.map(loc => ({
        ...loc,
        collectibles: loc.collectibles.map(c => ({
          ...c,
          _slug: slugMap.get(c.id)!,
        }))
      }))
    }));

    if (sortMode !== 'alphabetical') return dataWithSlugs;

    const sorted = dataWithSlugs
      .flatMap(level =>
        level.locations.flatMap(loc =>
          loc.collectibles.map(c => ({
            ...c,
            _levelName: level.level_name,
            _locationName: loc.location_name,
          }))
        )
      )
      .sort((a, b) => a.title.localeCompare(b.title));

    if (sorted.length === 0) return [];

    return [{
      level_id: 0,
      level_name: 'All',
      level_order: 0,
      type_id: dataWithSlugs[0]?.type_id || 0,
      locations: [{
        location_id: 0,
        location_name: 'A\u2013Z',
        location_order: 0,
        collectibles: sorted
      }]
    }];
  }, [filteredBySubtype, sortMode, slugMap]);

  // The lightbox holds the cards this page shows (after its cycle and subtype filters
  // and A-Z sort), in page order.
  const { onImageClick, lightbox } = usePageLightbox(sortedLevelData, typePageGalleries);

  // The gallery where the page opens loads eagerly, in the view the cycle, subtype and A-Z
  // controls leave (typePriorityId), keyed by id since each section sees only its own slice.
  const openingHash = useOpeningHash(`${category}/${typeName}`);
  const priorityId = useMemo(
    () => typePriorityId(sortedLevelData, slugMap, openingHash.slice(1)),
    [sortedLevelData, slugMap, openingHash]
  );

  // In A-Z mode the flat article cards drive the highlight as well as the
  // section wrappers; selector order preserves the original observe order.
  const [activeSection, setActiveSection] = useActiveSection(
    sortMode === 'alphabetical' ? ['section[id]', 'article[id]'] : ['section[id]'],
    [sortedLevelData, sortMode]
  );
  const resetActiveSection = () => setActiveSection('');
  // The h1 Back to top, and a link to the bare page from a card, give focus to.
  const headingRef = useRef<HTMLHeadingElement>(null);

  const view: PageFilters = { cycle: cycleFilter, subtype: subtypeFilter, sort: sortMode };
  const setFilters = (next: PageFilters) => {
    if (next.cycle !== cycleFilter) setCycleFilter(next.cycle);
    if (next.subtype !== subtypeFilter) setSubtypeFilter(next.subtype);
    if (next.sort !== sortMode) setSortMode(next.sort);
  };

  // Once per navigation, in render so its own commit (the jump included) shows the right list,
  // and in state, not refs: React may set a render aside. A new type, Back or Forward takes the
  // entry's filters. Chained, so each pass sees what the last one set.
  const [navFor, setNavFor] = useState(location);
  // The link or search result whose card, level or section waits for the data to be shown.
  const [revealFor, setRevealFor] = useState<Location | null>(null);
  const [revealNote, setRevealNote] = useState('');
  const [filtersFor, setFiltersFor] = useState(typeName);
  if (location !== navFor) {
    setNavFor(location);
    if (typeName !== filtersFor) {
      setFiltersFor(typeName);
      setActiveSection('');
    }
    if (typeName !== filtersFor || navigationType === NavigationType.Pop) {
      setFilters(readFilters(location.state, location.pathname));
    }
    // A link or search result shows the card, level or section it names, though a filter or
    // A-Z hides it; Back and Forward put back what the entry showed instead.
    const reveal = navigationType !== NavigationType.Pop && location.hash ? location : null;
    if (reveal !== revealFor) setRevealFor(reveal);
    if (revealNote) setRevealNote('');
  } else if (revealFor === location && levelData.length > 0) {
    setRevealFor(null);
    const id = hashTarget(location.hash);
    const card = id === null ? undefined : cardsBySlug.get(id);
    // Else a level or section: A-Z shows none, and the filters may hide it.
    const place = card ? null : typePlaceName(levelData, id);
    const shown = card ? revealFilters(view, card, showSubtypeFilter)
      : place !== null ? revealPlace(view, typePlaceName(filteredBySubtype, id) !== null)
      : view;
    const name = card?.title ?? place;
    if (name !== null && shown !== view) {
      setFilters(shown);
      const filterAll = shown.cycle !== view.cycle || shown.subtype !== view.subtype;
      setRevealNote(shown.sort === view.sort ? REVEAL_COPY.shown(name)
        : filterAll ? REVEAL_COPY.azOffAndShown(name) : REVEAL_COPY.azOff(name));
    }
  } else if (levelData.length > 0) {
    // A filter the loaded page doesn't offer goes back to All: one kept from before a content
    // change, or a subtype whose select the cycle pills have taken the place of.
    setFilters(offeredFilters(view, showCycleFilter ? availableCycles : [],
      showSubtypeFilter && !showCycleFilter ? pageSubtypes : null));
  }

  // The entry keeps what it shows, for Back, Forward and a reload. The router's copy of the
  // entry's state goes stale here: never pass location.state on.
  useEffect(() => {
    // Not while a reveal waits for the data, or the entry keeps what hides its card, level or
    // section.
    if (revealFor === location) return;
    rememberFilters(window.history, location, window.location.pathname,
      { cycle: cycleFilter, subtype: subtypeFilter, sort: sortMode });
  }, [location, cycleFilter, subtypeFilter, sortMode, revealFor]);

  // Once per navigation, when the cards are on screen.
  const ready = levelData.length > 0 && !isError;
  useHashJump(ready, scrollToCard, headingRef);
  usePageReady(ready);
  // A signed-in reader's progress can wrap the found line, so a restore waits for it, a little.
  useLateContent(null, !progressLoading, PROGRESS_WAIT_MS);

  // Format type name for display
  const displayTypeName = typeName
    ? typeName.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
    : '';

  // Count totals (use full data for header, filtered for display). Quantity-
  // weighted (a ×2 card counts 2) — the site-wide unit, matching the progress
  // page and stats endpoint; ×N badges stay on cards.
  const totalCollectibles = levelData.reduce((sum, level) =>
    sum + level.locations.reduce((locSum, loc) =>
      locSum + loc.collectibles.reduce((s, c) => s + (c.quantity || 1), 0), 0), 0
  );
  const totalLevels = levelData.length;

  const filteredTotal = filteredBySubtype.reduce((sum, level) =>
    sum + level.locations.reduce((locSum, loc) =>
      locSum + loc.collectibles.reduce((s, c) => s + (c.quantity || 1), 0), 0), 0
  );

  const categoryImageMap = category === 'upgrades' ? UPGRADE_IMAGES
    : category === 'cosmetics' ? COSMETIC_IMAGES
    : COLLECTIBLE_IMAGES;
  const collectibleOgImage = typeName && categoryImageMap[typeName]
    ? ogImageUrl(categoryImageMap[typeName])
    : undefined;

  const structuredDataSchemas = useMemo(() => {
    if (levelData.length === 0) return undefined;

    let position = 0;

    const itemListSchema = {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: `${displayTypeName} in Stellar Blade`,
      description: `All ${totalCollectibles} ${displayTypeName} across ${totalLevels} levels`,
      numberOfItems: totalCollectibles,
      category: displayTypeName,
      itemListElement: levelData.flatMap(level =>
        level.locations.flatMap(location =>
          location.collectibles.map(collectible => {
            position++;
            return {
              '@type': 'ListItem',
              position,
              name: collectible.title,
              description: descriptionPlainText(collectible.description),
              ...(collectible.images?.[0] && {
                image: collectible.images[0].url
              })
            };
          })
        )
      )
    };

    return [itemListSchema];
  }, [levelData, displayTypeName, totalCollectibles, totalLevels]);

  // Generate table of contents links
  const activeLevelName = useMemo(() =>
    sortedLevelData.find(level =>
      level.locations.some(loc => {
        const sectionId = typeSectionId(level.level_name, loc.location_name);
        return sectionId === activeSection;
      })
    )?.level_name || sortedLevelData[0]?.level_name,
    [sortedLevelData, activeSection]
  );

  const tocLinks = useMemo(() => {
    if (sortMode === 'alphabetical') {
      const allCollectibles = sortedLevelData[0]?.locations[0]?.collectibles || [];
      return [{
        mainLink: '#all',
        // Quantity-weighted, matching the page header's unit.
        title: `${allCollectibles.reduce((s, c) => s + (c.quantity || 1), 0)} ${displayTypeName}`,
        subLinks: allCollectibles.map(c => ({
          href: `#${c._slug || slugifyTitle(c.title)}`,
          title: c.title
        }))
      }];
    }

    return sortedLevelData.map(level => {
      const levelId = typeLevelId(level.level_name);

      return {
        mainLink: `#${levelId}`,
        title: level.level_name,
        subLinks: level.level_name === activeLevelName ? level.locations.map(loc => ({
          href: `#${typeSectionId(level.level_name, loc.location_name)}`,
          title: loc.location_name
        })) : undefined
      };
    });
  }, [sortedLevelData, sortMode, activeLevelName, displayTypeName]);

  const categoryLabel = category === 'upgrades' ? 'All Upgrades'
    : category === 'cosmetics' ? 'All Cosmetics'
      : 'All Collectibles'

  const handleTocNavigate = useCallback((href: string) => {
    const targetId = href.substring(1);

    if (sortMode === 'alphabetical') {
      setActiveSection(targetId);
      return;
    }

    // Check if this is a level link (e.g. #wasteland) vs a section link (e.g. #wasteland-scrap-yard)
    const matchedLevel = sortedLevelData.find(level => {
      const levelId = typeLevelId(level.level_name);
      return levelId === targetId;
    });

    if (matchedLevel && matchedLevel.locations.length > 0) {
      // Clicked a level — set activeSection to its first location so sublinks open immediately
      const firstLoc = matchedLevel.locations[0];
      const sectionId = typeSectionId(matchedLevel.level_name, firstLoc.location_name);
      setActiveSection(sectionId);
    } else {
      // Clicked a sublink — set directly
      setActiveSection(targetId);
    }
  }, [sortedLevelData, sortMode, setActiveSection]);

  // Check for invalid type FIRST (before loading state). isValidType is the
  // real gate (it also 404s cross-category URLs like /upgrades/passcodes);
  // the isTypeSlug clauses are runtime-redundant and exist to narrow typeName
  // for the TYPE_SEO lookup.
  if (!isValidType || !typeName || !isTypeSlug(typeName)) {
    return <ErrorPage code={404} />;
  }

  const { title: seoTitle, description: seoDescription } = TYPE_SEO[typeName];
  // Title and description are static per type, so every render state (loading
  // included) carries the same head tags.
  const seo = (
    <SEO
      title={seoTitle}
      description={seoDescription}
      canonical={`/${category}/${typeName}`}
      ogImage={collectibleOgImage}
    />
  );

  // Says when a link or search result put a filter back to All or turned A-Z off. First in the
  // page in its loading and loaded forms alike, so it is in place before a reveal that waited
  // for the data.
  const revealRegion = <span className="sr-only" aria-live="polite">{revealNote}</span>;

  // Loading state
  if (awaitingData(typeQuery)) {
    return (
      <div className="flex-1 bg-primary">
        {revealRegion}
        {seo}
        <div className="container mx-auto px-3 py-8">
          <div className="flex gap-8">
            <aside
              // Its Contents nav is the landmark; as an aside it was an unnamed one around it.
              role="none"
              className="hidden lg:block w-64 flex-shrink-0"
            >
              <TableOfContentsSkeleton />
            </aside>

            <div className="flex-1 min-w-0">
              <div className="mb-8">
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-start sm:justify-between gap-4">
                  <div>
                    <h1 className="text-3xl md:text-4xl font-bold text-gray-100 mb-2">{displayTypeName}</h1>
                    <div className="h-6 w-40 bg-gray-700/50 rounded animate-pulse" />
                  </div>

                  <div className="flex justify-end sm:justify-start order-3 sm:order-none">
                    {/* On when the entry kept A-Z, as the real button will be. */}
                    <div className={`px-3 py-1.5 text-sm rounded-lg border ${sortMode === 'alphabetical' ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-400' : 'bg-gray-800/50 border-gray-700 text-gray-400'}`}>
                      A–Z
                    </div>
                  </div>

                  {TYPE_DESCRIPTIONS[typeName] && (
                    <p className="text-gray-300 order-2 sm:order-none sm:basis-full">
                      {TYPE_DESCRIPTIONS[typeName]}
                    </p>
                  )}
                </div>
              </div>

              <CollectibleSectionSkeleton id="skeleton-1" cardCount={3} hideTypeBadge />
              <CollectibleSectionSkeleton id="skeleton-2" cardCount={3} hideTypeBadge />
              <CollectibleSectionSkeleton id="skeleton-3" cardCount={3} hideTypeBadge />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Show error page with appropriate code
  if (isError) {
    return <QueryError error={error} onRetry={() => void refetch()} />;
  }

  if (levelData.length === 0) {
    return <ErrorPage code={404} />;
  }

  return (
    <div className="flex-1 bg-primary">
      {revealRegion}
      {seo}
      <StructuredData
        type="CollectionPage"
        headline={`${displayTypeName} - Stellar Blade Guide`}
        description={`All ${totalCollectibles} ${displayTypeName} across ${totalLevels} levels in Stellar Blade.`}
        extraSchemas={structuredDataSchemas}
        breadcrumbs={[
          { name: SECTION_LABELS[category], path: `/${category}` },
          { name: displayTypeName, path: `/${category}/${typeName}` },
        ]}
      />
      <div className="container mx-auto px-3 py-8">
        <div className="flex gap-8">
          {/* Sidebar with TOC */}
          <aside
            // Its Contents nav is the landmark; as an aside it was an unnamed one around it.
            role="none"
            className="hidden lg:block w-64 flex-shrink-0"
          >
            {/* Clears the fixed navbar — see the note in LevelDetailPage. Derived
                from --nav-height so it cannot drift, and so print keeps the
                original 32px. This is the page where the budgets bind: at a
                700px window the TOC's scroller actually scrolls and only ~26px
                sits below the Back to top button. */}
            <div className="sticky top-[calc(var(--nav-height)+2rem)] pb-4 [@media(height<27rem)]:max-h-[calc(100vh-var(--nav-height)-2rem)] [@media(height<27rem)]:overflow-y-auto [@media(height<27rem)]:focus-inset custom-scrollbar">
              <TableOfContents
                links={tocLinks}
                currentLevel={typeName}
                activeSection={activeSection}
                onNavigate={handleTocNavigate}
              />
              <div className="mt-3">
                <BackToTop onScrollToTop={resetActiveSection} headingRef={headingRef} />
              </div>
            </div>
          </aside>

          <div className="flex-1 min-w-0">
            {/* Page header + filters */}
            <div className="mb-8">
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-start sm:justify-between gap-4">
                <div>
                  <h1 ref={headingRef} className="text-3xl md:text-4xl font-bold text-gray-100 mb-2">{displayTypeName}</h1>
                  <p className="text-gray-300">
                    {(cycleFilter !== 'All' || subtypeFilter !== 'All')
                      ? `${filteredTotal} of ${totalCollectibles} ${displayTypeName}${cycleFilter !== 'All' ? ` (${cycleLabel(cycleFilter)})` : ''}${subtypeFilter !== 'All' ? ` (${subtypeFilter})` : ''}`
                      : `${totalCollectibles} ${displayTypeName}`
                    }
                    {completedIds.size > 0 && (() => {
                      // Over the entries the count line counts, so the cycle and subtype
                      // filters narrow both.
                      const found = filteredBySubtype
                        .flatMap(l => l.locations.flatMap(loc => loc.collectibles))
                        .filter(c => completedIds.has(c.id))
                        .reduce((sum, c) => sum + (c.quantity || 1), 0);
                      if (found === 0) return null;
                      return <span className="text-cyan-400 ml-2">· {found === filteredTotal ? `all ${found}` : found} found</span>;
                    })()}
                  </p>
                </div>

                {/* Cycle filter */}
                {showCycleFilter && (
                  <div className="flex items-center justify-between w-full sm:w-auto sm:gap-2 order-3 sm:order-none">
                    <div className="flex flex-wrap items-center gap-2">
                      {['All', ...availableCycles].map(cycle => (
                        <button
                          key={cycle}
                          onClick={() => { setCycleFilter(cycle); setRevealNote(''); }}
                          // Says which pill is selected, which the tint alone can't.
                          aria-pressed={cycleFilter === cycle}
                          title={`Show ${cycle === 'All' ? 'all' : cycleLabel(cycle)} ${displayTypeName}`}
                          className={`px-3 py-1.5 text-sm rounded-lg border transition-colors cursor-pointer ${cycleFilter === cycle
                            ? PILL_SELECTED
                            : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:border-gray-600 hover:text-gray-300'
                            }`}
                        >
                          {cycleLabel(cycle)}
                        </button>
                      ))}
                    </div>

                    <div className="w-px h-6 bg-gray-700 mx-2" />

                    {/* shrink-0: short of room, the pills wrap rather than the label. */}
                    <button
                      onClick={() => { setSortMode(sortMode === 'alphabetical' ? 'default' : 'alphabetical'); setRevealNote(''); }}
                      aria-pressed={sortMode === 'alphabetical'}
                      title="Sort alphabetically"
                      className={`shrink-0 px-3 py-1.5 text-sm rounded-lg border transition-colors cursor-pointer ${sortMode === 'alphabetical'
                        ? PILL_SELECTED
                        : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:border-gray-600 hover:text-gray-300'
                        }`}
                    >
                      A–Z
                    </button>
                  </div>
                )}

                {!showCycleFilter && (
                  <div className="flex items-center justify-end sm:justify-start gap-2 order-3 sm:order-0">
                    {showSubtypeFilter && (
                      <>
                        {/* The native arrow sits against the border whatever the padding, so
                            the chevron is drawn here, inset as on the Manage progress Scope. */}
                        <div className="relative">
                          <select
                            value={subtypeFilter}
                            onChange={(e) => { setSubtypeFilter(e.target.value); setRevealNote(''); }}
                            title={`Show ${displayTypeName} of a specific subtype`}
                            className="appearance-none bg-gray-800/50 border border-gray-700 text-gray-300 text-sm rounded-lg pl-3 pr-10 py-1.5 cursor-pointer scheme-dark focus:outline-hidden focus:ring-1 focus:ring-cyan-500/50 focus:border-cyan-500/50"
                          >
                            <option value="All">All ({subtypeCounts.total})</option>
                            {SUBTYPE_ORDER
                              .filter(s => subtypeCounts.counts.has(s))
                              .map(s => (
                                <option key={s} value={s}>
                                  {s} ({subtypeCounts.counts.get(s)})
                                </option>
                              ))
                            }
                          </select>
                          <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                        </div>
                        <div className="w-px h-6 bg-gray-700 mx-2" />
                      </>
                    )}
                    <button
                      onClick={() => { setSortMode(sortMode === 'alphabetical' ? 'default' : 'alphabetical'); setRevealNote(''); }}
                      aria-pressed={sortMode === 'alphabetical'}
                      title="Sort alphabetically"
                      className={`px-3 py-1.5 text-sm rounded-lg border transition-colors cursor-pointer ${sortMode === 'alphabetical'
                        ? PILL_SELECTED
                        : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:border-gray-600 hover:text-gray-300'
                        }`}
                    >
                      A–Z
                    </button>
                  </div>
                )}

                {TYPE_DESCRIPTIONS[typeName] && (
                  <p className="text-gray-300 order-2 sm:order-none sm:basis-full">
                    {TYPE_DESCRIPTIONS[typeName]}
                  </p>
                )}
              </div>
            </div>
            {/* Mobile TOC */}
            <FloatingTOC
              links={tocLinks}
              currentLevel={typeName}
              activeSection={activeSection}
              onNavigate={handleTocNavigate}
            />
            <MobileBackToTop onScrollToTop={resetActiveSection} headingRef={headingRef} />

            {/* Collectibles grouped by level (or flat A-Z), in the order usePageLightbox walks them
                (typePageGalleries) and typePageAnchors lists their ids (utils/pageAnchors.ts) */}
            {sortedLevelData.map((level, levelIndex) => (
              <div key={level.level_id} id={typeLevelId(level.level_name)} className="space-y-8 scroll-anchor">
                {level.locations.map((location, locationIndex) => {
                  const sectionId = typeSectionId(level.level_name, location.location_name);

                  return (
                    <CollectibleSection
                      key={location.location_id}
                      id={sectionId}
                      title={sortMode === 'alphabetical' ? '' : location.location_name}
                      levelName={sortMode === 'alphabetical' ? '' : level.level_name}
                      collectibles={location.collectibles}
                      onImageClick={onImageClick}
                      priorityId={priorityId}
                      hideTypeBadge
                      isCompleted={isCompleted}
                      isToggling={isToggling}
                      onToggleProgress={toggleProgress}
                      isLast={levelIndex === sortedLevelData.length - 1 && locationIndex === level.locations.length - 1}
                    />
                  );
                })}
              </div>
            ))}

            {/* Empty state when filter yields no results */}
            {sortedLevelData.length === 0 && cycleFilter !== 'All' && (
              <div className="bg-secondary rounded-lg p-8 border border-zinc-800 text-center">
                <p className="text-gray-400">No {cycleLabel(cycleFilter)} {displayTypeName} found.</p>
              </div>
            )}

            {/* Footer navigation */}
            <div className="mt-8 pt-8 border-t border-gray-800">
              <div className="flex flex-col sm:flex-row justify-between items-stretch gap-3">
                {/* Next Type - first on mobile, right on desktop */}
                {nextType ? (
                  <Link
                    to={`/${category}/${nextType}`}
                    className="group w-full sm:w-auto order-1 sm:order-2 rounded-xl"
                    onMouseEnter={() => void prefetchCollectiblesByType(nextType, category)}
                  >
                    <div className="flex items-center gap-3 p-3 md:px-5 md:py-4 bg-gradient-to-r from-cyan-600/20 to-cyan-500/10 hover:from-cyan-600/30 hover:to-cyan-500/20 border border-cyan-500/30 hover:border-cyan-500/50 rounded-xl transition-all duration-200 shadow-lg shadow-cyan-500/10 hover:shadow-cyan-500/20">
                      <div className="flex-1 min-w-0 text-right">
                        <div className="text-xs text-cyan-400 mb-0.5">Next</div>
                        <div className="text-sm font-medium text-white truncate">
                          {nextType.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')}
                        </div>
                      </div>
                      <div className="p-2 bg-cyan-500/20 rounded-lg group-hover:bg-cyan-500/30 transition-colors">
                        <ArrowLeft className="w-4 h-4 text-cyan-400 rotate-180 group-hover:translate-x-0.5 transition-all" />
                      </div>
                    </div>
                  </Link>
                ) : (
                  <Link
                    to={`/${category}`}
                    className="group w-full sm:w-auto order-1 sm:order-2 rounded-xl"
                  >
                    <div className="flex items-center gap-3 p-3 md:px-5 md:py-4 bg-gradient-to-r from-cyan-600/20 to-cyan-500/10 hover:from-cyan-600/30 hover:to-cyan-500/20 border border-cyan-500/30 hover:border-cyan-500/50 rounded-xl transition-all duration-200 shadow-lg shadow-cyan-500/10 hover:shadow-cyan-500/20">
                      <div className="flex-1 min-w-0 text-right">
                        <div className="text-xs text-cyan-400 mb-0.5">Finished</div>
                        <div className="text-sm font-medium text-white">
                          {categoryLabel}
                        </div>
                      </div>
                      <div className="p-2 bg-cyan-500/20 rounded-lg group-hover:bg-cyan-500/30 transition-colors">
                        <ArrowLeft className="w-4 h-4 text-cyan-400 rotate-180 group-hover:translate-x-0.5 transition-all" />
                      </div>
                    </div>
                  </Link>
                )}

                {/* Previous Type - second on mobile, left on desktop */}
                {previousType ? (
                  <Link
                    to={`/${category}/${previousType}`}
                    className="group w-full sm:w-auto order-2 sm:order-1 rounded-xl"
                    onMouseEnter={() => void prefetchCollectiblesByType(previousType, category)}
                  >
                    <div className="flex items-center gap-3 p-3 md:px-5 md:py-4 bg-gray-800/50 hover:bg-gray-800 border border-gray-700 hover:border-gray-600 rounded-xl transition-all duration-200">
                      <div className="p-2 bg-gray-700/50 rounded-lg group-hover:bg-gray-700 transition-colors">
                        <ArrowLeft className="w-4 h-4 text-gray-400 group-hover:text-white group-hover:-translate-x-0.5 transition-all" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-gray-400 mb-0.5">Previous</div>
                        <div className="text-sm font-medium text-gray-200 group-hover:text-white transition-colors truncate">
                          {previousType.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')}
                        </div>
                      </div>
                    </div>
                  </Link>
                ) : (
                  <div className="hidden sm:block order-2 sm:order-1"></div>
                )}
              </div>
            </div>
            <CommentSection contentType="collectible" contentId={levelData[0].type_id} />
          </div>
        </div>
      </div>

      {/* Lightbox */}
      <PageLightbox {...lightbox} />
    </div>
  );
}

export default CollectibleTypeDetailPage;