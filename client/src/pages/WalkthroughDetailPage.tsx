import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent } from 'react'
import { useParams, Link, NavigationType, useLocation, useNavigationType } from 'react-router-dom'
import { useWalkthrough, useWalkthroughsByType } from '../hooks/useWalkthroughs'
import QueryError from '../components/QueryError'
import { useToast } from '../context/ToastContext'
import { List, ArrowLeft, Clock, Gift } from 'lucide-react'
import PageLightbox from '../components/PageLightbox'
import WalkthroughContent from '../components/WalkthroughContent'
import { parseDescription } from '../utils/parseDescription'
import WalkthroughContentSkeleton from '../components/WalkthroughContentSkeleton'
import ErrorPage from './ErrorPage'
import TableOfContents from '../components/TableOfContents'
import TableOfContentsSkeleton from '../components/TableOfContentsSkeleton'
import { usePrefetch } from '../hooks/usePrefetch'
import { useActiveSection } from '../hooks/useActiveSection'
import { useHashJump } from '../hooks/useHashJump'
import { useOpeningHash } from '../hooks/useOpeningHash'
import { usePageLightbox, walkthroughGalleries } from '../hooks/usePageLightbox'
import { usePageReady, useLateContent, LATE_WAIT_MS } from '../hooks/useScrollMemory'
import { ogImageUrl } from '../utils/image'
import { scrollToElement } from '../utils/scrollToElement'
import { walkthroughTypeName } from '../utils/walkthroughTypeName'
import { sectionAnchor, slugifySection } from '../utils/slugify'
import { walkthroughPriorityIndex } from '../utils/pageAnchors'
import { serverWalkthroughTitle } from '../utils/serverHead'
import { focusInPlace, focusLeftNowhere, giveUpFocus, pressedByKey, startTabHere } from '../utils/focus'
import { WALKTHROUGH_IMAGES } from '../constants/categoryImages'
import { walkthroughPageSeo } from '../constants/walkthroughSeo'
import { SECTION_LABELS } from '../constants/sections'
import SEO from '../components/SEO';
import StructuredData from '../components/StructuredData';
import CommentSection from '../components/comments/CommentSection'
import FloatingTOC from '../components/FloatingTOC'
import BackToTop from '../components/BackToTop'
import MobileBackToTop from '../components/MobileBackToTop'
import { awaitingData } from '../utils/queryState'

function WalkthroughDetailPage() {
  const { type, slug } = useParams<{ type: string; slug: string }>();
  const location = useLocation();
  const navigationType = useNavigationType();
  // Hand-written head copy for a page that has it in seo.json (the fishing
  // guide); every other walkthrough keeps the generated strings.
  const pageSeo = walkthroughPageSeo(type!, slug!);

  const walkthroughQuery = useWalkthrough(type!, slug!);
  const { data: walkthrough, isError, error, refetch } = walkthroughQuery;
  const navQuery = useWalkthroughsByType(type!);
  const { data: allWalkthroughs = [], isLoading: navLoading, isError: navError } = navQuery;
  const { prefetchWalkthroughBySlug } = usePrefetch();
  const { showToast } = useToast();
  const [activeSection, , holdLight] = useActiveSection('.walkthrough-content', [walkthrough]);
  // A Contents click keeps its entry lit until the page moves.
  const holdContents = useCallback((href: string) => holdLight(href.slice(1)), [holdLight]);
  // The lightbox holds every section's images, in page order, keyed by section index.
  const { onImageClick, lightbox } = usePageLightbox(walkthrough?.content, walkthroughGalleries);

  // The h1 Back to top and a link to the bare page give focus to, and Previous or Next once the
  // page it opens shows: the page stays mounted, so with that page's data cached focus stayed on
  // the same link, now leading further on, and without it dropped to the page with the skeleton.
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Once per navigation, when the walkthrough is on screen.
  const ready = !!walkthrough && !isError;
  useHashJump(ready, scrollToElement, headingRef);
  usePageReady(ready);

  // Prev/next nav is secondary content — surface its load failure as a toast,
  // but only once the page itself shows: an unknown type's list can 404 before
  // its walkthrough does, which then shows the 404 page.
  useEffect(() => {
    if (navError && ready) showToast("Couldn't load previous/next walkthroughs.");
  }, [navError, ready, showToast]);
  // Below sm, Previous and Next show above the comments once the category list lands; from sm up
  // they take the row the skeleton card held, at its height.
  const footerRef = useRef<HTMLDivElement>(null);
  const footerGrows = window.matchMedia('(width < 40rem)').matches;
  useLateContent(footerRef, !navLoading || !footerGrows, LATE_WAIT_MS);

  // Previous or Next followed by a key gives the page it opens focus on its h1, once ready. A tap or a
  // click moves none (on iOS a tap focuses nothing); a link a click focused, which now leads further
  // on, gives it up, and one the skeleton took leaves the next Tab to start where the reader is.
  const footerTarget = useRef<{ to: string; byKey: boolean; focused: boolean } | null>(null);
  const followFooter = (e: MouseEvent, to: string) => {
    if (e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
    footerTarget.current = { to, byKey: pressedByKey(e), focused: document.activeElement === e.currentTarget };
  };
  useLayoutEffect(() => {
    const target = footerTarget.current;
    if (!target) return;
    if (navigationType === NavigationType.Pop || location.pathname !== target.to) {
      footerTarget.current = null;
      return;
    }
    if (!ready) return;
    footerTarget.current = null;
    const active = document.activeElement;
    const inFooter = active instanceof HTMLElement && !!footerRef.current?.contains(active);
    if (!target.byKey) {
      if (inFooter) giveUpFocus(active);
      else if (target.focused && focusLeftNowhere()) startTabHere();
    } else if (focusLeftNowhere() || inFooter) {
      // Unless the reader moved focus on meanwhile.
      if (headingRef.current) focusInPlace(headingRef.current, { preventScroll: true });
    }
  }, [ready, location, navigationType]);

  // Places the gallery the page loads first (priorityIdx, set after the loading state's early return).
  const openingHash = useOpeningHash(`${type}/${slug}`);

  // Find current, previous, and next walkthroughs
  const currentIndex = allWalkthroughs.findIndex(w => w.slug === slug);
  const previousWalkthrough = currentIndex > 0 ? allWalkthroughs[currentIndex - 1] : null;
  const nextWalkthrough = currentIndex >= 0 && currentIndex < allWalkthroughs.length - 1
    ? allWalkthroughs[currentIndex + 1]
    : null;

  if (awaitingData(walkthroughQuery)) {
    // On a full page load the server already injected this walkthrough's real
    // title, so reuse it rather than flashing the mission-type name in the tab
    // and heading. It is null after a client-side navigation, on a shell with
    // no injected head, and on every head that is not a walkthrough row — in
    // which case the mission-type name keeps the tab and head tags populated.
    const typeDisplay = walkthroughTypeName(type!);
    const serverTitle = serverWalkthroughTitle(location.pathname, typeDisplay);
    return (
      <div className="flex-1 bg-primary">
        <SEO
          title={pageSeo?.title ?? (serverTitle ? `${serverTitle} Walkthrough` : `${typeDisplay} Walkthrough`)}
          description={pageSeo?.description ?? `${typeDisplay} walkthrough for Stellar Blade. Step-by-step guide with screenshots and tips.`}
          canonical={`/walkthroughs/${type}/${slug}`}
          ogImage={WALKTHROUGH_IMAGES[type!] ? ogImageUrl(WALKTHROUGH_IMAGES[type!]) : undefined}
        />
        <div className="container mx-auto px-3 py-8">
          <div className="flex gap-8">
            {/* Skeleton sidebar - exact match */}
            <aside
              // Its Contents nav is the landmark; as an aside it was an unnamed one around it.
              role="none"
              className="hidden lg:block w-64 shrink-0"
            >
              <TableOfContentsSkeleton />
            </aside>

            {/* Skeleton main content */}
            <div className="flex-1 min-w-0">
              {/* Page header skeleton */}
              <div className="mb-8">
                {serverTitle ? (
                  <h1 className="text-3xl md:text-4xl font-bold text-gray-100 mb-2">
                    {serverTitle}
                  </h1>
                ) : (
                  <div className="h-9 md:h-10 w-96 bg-gray-700 rounded-lg animate-pulse" />
                )}
                <div className="h-6 w-80 bg-gray-700 rounded mt-2 animate-pulse" />
                {type !== 'main-story' && (
                  <div className="h-5 w-72 bg-gray-700/50 rounded mt-2 animate-pulse" />
                )}
              </div>

              {/* Objectives skeleton */}
              <div className="mb-8 p-4 bg-secondary rounded-lg border border-gray-800">
                <div className="flex items-center gap-2 mb-3">
                  <div className="w-5 h-5 bg-purple-400/50 rounded animate-pulse"></div>
                  <div className="h-7 w-32 bg-gray-700 rounded animate-pulse"></div>
                </div>
                <ul className="space-y-2">
                  {[1, 2, 3].map((i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-purple-400 font-bold">•</span>
                      <div className="h-6 w-96 bg-gray-700 rounded animate-pulse"></div>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Walkthrough content skeletons — mb-4 matches the loaded
                  section, so nothing below it shifts when data lands. */}
              <section className="mb-8 space-y-8">
                <WalkthroughContentSkeleton />
                <WalkthroughContentSkeleton />
                <WalkthroughContentSkeleton />
              </section>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (isError) {
    return <QueryError error={error} onRetry={() => void refetch()} />;
  }

  if (!walkthrough) {
    return <ErrorPage code={404} />;
  }

  const tocLinks = [{
    mainLink: `#${slugifySection(walkthrough.content.find(c => c.section_title)?.section_title || 'start')}`,
    title: walkthrough.title,
    subLinks: walkthrough.content
      .filter(content => content.section_title)
      .map(content => ({
        href: `#${slugifySection(content.section_title!)}`,
        title: content.section_title!
      }))
  }];

  // "boss strategies" is only claimed when the walkthrough actually documents a
  // boss (some side quests have one; several main-story missions do not).
  // Shared by the meta description and both structured-data descriptions so
  // all three always agree.
  const hasBossFight = walkthrough.content.some(block => block.is_boss);

  // The gallery where the page opens loads eagerly (walkthroughPriorityIndex); -1 matches none.
  const priorityIdx = walkthroughPriorityIndex(walkthrough.content, openingHash.slice(1));
  const pageDescription = pageSeo?.description ?? `${walkthrough.title} walkthrough for Stellar Blade${walkthrough.level ? ` (${walkthrough.level})` : ''}. Step-by-step guide with ${hasBossFight ? 'screenshots, tips, and boss strategies' : 'screenshots and tips'}.`;

  return (
    <div className="flex-1 bg-primary">
      <SEO
        title={pageSeo?.title ?? `${walkthrough.title} Walkthrough`}
        description={pageDescription}
        canonical={`/walkthroughs/${type}/${slug}`}
        ogImage={(() => {
          const src = walkthrough.thumbnail_url
            ?? walkthrough.content.find(c => c.images?.length > 0)?.images[0]?.url;
          return src ? ogImageUrl(src) : undefined;
        })()}
      />
      <StructuredData
        type="WebPage"
        headline={walkthrough.title}
        description={pageDescription}
        breadcrumbs={[
          { name: SECTION_LABELS.walkthroughs, path: '/walkthroughs' },
          { name: walkthroughTypeName(type!), path: `/walkthroughs/${type}` },
          { name: walkthrough.title, path: `/walkthroughs/${type}/${slug}` },
        ]}
        extraSchemas={[{
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: walkthrough.title,
          ...(walkthrough.subtitle && { alternativeHeadline: walkthrough.subtitle }),
          description: pageDescription,
          articleSection: walkthrough.mission_type,
          ...(walkthrough.content.find(c => c.images?.length > 0)?.images[0] && {
            image: walkthrough.content.find(c => c.images?.length > 0)!.images[0].url
          }),
          wordCount: walkthrough.content.reduce((sum, c) => sum + c.text.split(/\s+/).length, 0),
          isPartOf: {
            '@type': 'WebSite',
            name: 'Stellar Blade Guide',
            url: 'https://stellarbladeguide.com'
          },
          publisher: {
            '@type': 'Organization',
            name: 'Stellar Blade Guide'
          }
        }]}
      />

      <div className="container mx-auto px-3 py-8">
        <div className="flex gap-8">
          {/* Sidebar */}
          <aside
            // Its Contents nav is the landmark; as an aside it was an unnamed one around it.
            role="none"
            className="hidden lg:block w-64 shrink-0"
          >
            {/* Clears the fixed navbar — see the note in LevelDetailPage. */}
            <div className="sticky top-[calc(var(--nav-height)+2rem)] pb-4 [@media(height<27rem)]:max-h-[calc(100vh-var(--nav-height)-2rem)] [@media(height<27rem)]:overflow-y-auto [@media(height<27rem)]:focus-inset custom-scrollbar">
              <TableOfContents
                links={tocLinks}
                activeSection={activeSection}
                onNavigate={holdContents}
              />
              <div className="mt-3">
                <BackToTop headingRef={headingRef} />
              </div>
            </div>
          </aside>

          <div className="flex-1 min-w-0">
            {/* Header */}
            <div className="mb-8">
              <h1 ref={headingRef} className="text-3xl md:text-4xl font-bold text-gray-100 mb-2">
                {walkthrough.title}
              </h1>
              {walkthrough.subtitle && (
                <p className="text-gray-300">{walkthrough.subtitle}</p>
              )}
              {walkthrough.available_after && (
                <div className="flex items-center gap-2 mt-2">
                  <Clock className="w-4 h-4 text-gray-400" />
                  <span className="text-sm text-gray-400">{walkthrough.available_after}</span>
                </div>
              )}
            </div>

            {/* Objectives */}
            {walkthrough.objectives && walkthrough.objectives.length > 0 && (
              <div id="objectives" className="mb-8 p-4 bg-secondary rounded-lg border border-gray-800 scroll-anchor">
                <div className="flex items-center gap-2 mb-3">
                  <List className="w-5 h-5 text-purple-400" />
                  <h2 className="text-lg font-semibold text-gray-100">Objectives</h2>
                </div>
                <ul className="space-y-2">
                  {walkthrough.objectives.map((objective, idx) => (
                    <li
                      key={idx}
                      id={`objective-${idx}`}
                      className="flex gap-2 walkthrough-content scroll-anchor"
                    >
                      <span className="text-purple-400 font-bold">•</span>
                      <span className="text-gray-300">{objective}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Mobile TOC */}
            <div className="lg:hidden mb-4">
              <FloatingTOC
                links={tocLinks}
                activeSection={activeSection}
                onNavigate={holdContents}
              />
              <MobileBackToTop headingRef={headingRef} />
            </div>

            {/* Content sections, in the order usePageLightbox walks them (walkthroughGalleries) and
                walkthroughPageAnchors lists their ids (utils/pageAnchors.ts) */}
            <section className="mb-8 space-y-8">
              {walkthrough.content.map((content, index) => (
                <div
                  key={`${walkthrough.slug}-${content.order}`}
                  id={sectionAnchor(content)}
                  className="walkthrough-content scroll-anchor"
                >
                  <WalkthroughContent
                    content={content}
                    galleryKey={index}
                    priority={index === priorityIdx}
                    onImageClick={onImageClick}
                  />
                </div>
              ))}
            </section>

            {/* Rewards */}
            {walkthrough.rewards && walkthrough.rewards.length > 0 && (
              <div className="mb-8 p-4 bg-secondary rounded-lg border border-gray-800">
                <div className="flex items-center gap-2 mb-3">
                  <Gift className="w-5 h-5 text-emerald-400" />
                  <h2 className="text-lg font-semibold text-gray-100">Rewards</h2>
                </div>
                <ul className="space-y-1.5">
                  {walkthrough.rewards.map((reward, idx) => (
                    <li key={idx} className="flex gap-2 text-gray-300">
                      <span className="text-emerald-400 font-bold">•</span>
                      <span className="flex-1">{parseDescription(reward)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Footer navigation */}
            <div ref={footerRef} className="mt-8 pt-8 border-t border-gray-800">
              <div className="flex flex-col sm:flex-row justify-between items-stretch gap-3">
                {/* Next Walkthrough - first on mobile, right on desktop */}
                {awaitingData(navQuery) ? (
                  // The Next card's box, while the list loads or waits offline: no "Finished" yet.
                  <div aria-hidden="true" className="w-full sm:w-auto order-1 sm:order-2 flex items-center gap-3 p-3 md:px-5 md:py-4 border border-gray-800 rounded-xl">
                    <div className="flex-1 min-w-0 flex flex-col items-end">
                      <div className="h-4 py-0.5 mb-0.5"><div className="h-full w-10 bg-gray-700 rounded animate-pulse" /></div>
                      <div className="h-5 py-0.5"><div className="h-full w-32 bg-gray-700 rounded animate-pulse" /></div>
                    </div>
                    <div className="size-8 bg-gray-700/50 rounded-lg animate-pulse" />
                  </div>
                ) : nextWalkthrough ? (
                  <Link
                    to={`/walkthroughs/${type}/${nextWalkthrough.slug}`}
                    className="group w-full sm:w-auto order-1 sm:order-2 rounded-xl"
                    onMouseEnter={() => void prefetchWalkthroughBySlug(type!, nextWalkthrough.slug)}
                    onClick={e => followFooter(e, `/walkthroughs/${type}/${nextWalkthrough.slug}`)}
                  >
                    <div className="flex items-center gap-3 p-3 md:px-5 md:py-4 bg-linear-to-r from-cyan-600/20 to-cyan-500/10 hover:from-cyan-600/30 hover:to-cyan-500/20 border border-cyan-500/30 hover:border-cyan-500/50 rounded-xl transition-all duration-200 shadow-lg shadow-cyan-500/10 hover:shadow-cyan-500/20">
                      <div className="flex-1 min-w-0 text-right">
                        <div className="text-xs text-cyan-400 mb-0.5">Next</div>
                        <div className="text-sm font-medium text-white truncate">
                          {nextWalkthrough.title}
                        </div>
                      </div>
                      <div className="p-2 bg-cyan-500/20 rounded-lg group-hover:bg-cyan-500/30 transition-colors">
                        <ArrowLeft className="w-4 h-4 text-cyan-400 rotate-180 group-hover:translate-x-0.5 transition-all" />
                      </div>
                    </div>
                  </Link>
                ) : (
                  <Link
                    to="/walkthroughs"
                    className="group w-full sm:w-auto order-1 sm:order-2 rounded-xl"
                  >
                    <div className="flex items-center gap-3 p-3 md:px-5 md:py-4 bg-linear-to-r from-cyan-600/20 to-cyan-500/10 hover:from-cyan-600/30 hover:to-cyan-500/20 border border-cyan-500/30 hover:border-cyan-500/50 rounded-xl transition-all duration-200 shadow-lg shadow-cyan-500/10 hover:shadow-cyan-500/20">
                      <div className="flex-1 min-w-0 text-right">
                        <div className="text-xs text-cyan-400 mb-0.5">Finished</div>
                        <div className="text-sm font-medium text-white">
                          All Walkthroughs
                        </div>
                      </div>
                      <div className="p-2 bg-cyan-500/20 rounded-lg group-hover:bg-cyan-500/30 transition-colors">
                        <ArrowLeft className="w-4 h-4 text-cyan-400 rotate-180 group-hover:translate-x-0.5 transition-all" />
                      </div>
                    </div>
                  </Link>
                )}

                {/* Previous Walkthrough - second on mobile, left on desktop */}
                {previousWalkthrough ? (
                  <Link
                    to={`/walkthroughs/${type}/${previousWalkthrough.slug}`}
                    className="group w-full sm:w-auto order-2 sm:order-1 rounded-xl"
                    onMouseEnter={() => void prefetchWalkthroughBySlug(type!, previousWalkthrough.slug)}
                    onClick={e => followFooter(e, `/walkthroughs/${type}/${previousWalkthrough.slug}`)}
                  >
                    <div className="flex items-center gap-3 p-3 md:px-5 md:py-4 bg-gray-800/50 hover:bg-gray-800 border border-gray-700 hover:border-gray-600 rounded-xl transition-all duration-200">
                      <div className="p-2 bg-gray-700/50 rounded-lg group-hover:bg-gray-700 transition-colors">
                        <ArrowLeft className="w-4 h-4 text-gray-400 group-hover:text-white group-hover:-translate-x-0.5 transition-all" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-gray-500 mb-0.5">Previous</div>
                        <div className="text-sm font-medium text-gray-200 group-hover:text-white transition-colors truncate">
                          {previousWalkthrough.title}
                        </div>
                      </div>
                    </div>
                  </Link>
                ) : (
                  <div className="hidden sm:block order-2 sm:order-1"></div>
                )}
              </div>
            </div>
            <CommentSection contentType="walkthrough" contentId={walkthrough.id} />
          </div>
        </div>
      </div>

      {/* Lightbox */}
      <PageLightbox {...lightbox} />
    </div>
  );
}

export default WalkthroughDetailPage;