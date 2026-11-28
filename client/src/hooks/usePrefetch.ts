import { useQueryClient } from '@tanstack/react-query'
import { api, type LevelWithLocations, type LocationWithCollectibles, type Walkthrough } from '../services/api'
import { WALKTHROUGHS, LEVELS, COLLECTIBLES, UPGRADES, COSMETICS } from '../constants/navigation'
import {
  WALKTHROUGH_IMAGES, LEVEL_IMAGES, COLLECTIBLE_IMAGES, UPGRADE_IMAGES, COSMETIC_IMAGES,
} from '../constants/categoryImages'
import type { SectionKey } from '../constants/sections'
import { buildSrcSet, gallerySizes, INDEX_CARD_SIZES } from '../utils/image'
import { loadedUrlCache } from '../utils/imageCache'
import {
  isCommentAnchor, levelLandingCards, typeLandingCards, walkthroughLandingSections,
} from '../utils/pageAnchors'
import { commentsQuery } from './useComments'

const prefetchedImageUrls = new Set<string>();
// Held until each image settles so nothing can be collected mid-flight. The
// load handler is the only writer to loadedUrlCache.
const inFlightImages = new Set<HTMLImageElement>();

// Warms one image through a detached <img> carrying the gallery's own srcset
// and sizes, so the browser runs its real candidate selection against the live
// viewport and we never have to guess which file it will pick. Nothing is
// written to loadedUrlCache until the bytes have actually arrived — a
// speculative entry would make the destination gallery skip its loading state
// and show an empty box for the whole download.
function warmImage(url: string, sizes: string) {
  if (prefetchedImageUrls.has(url)) return;
  prefetchedImageUrls.add(url);

  const img = new Image();
  // sizes before srcset: assigning srcset is what queues candidate selection.
  img.sizes = sizes;
  // No src: when srcset carries w descriptors the spec ignores src for
  // selection, so srcset + sizes alone reproduces what ImageGallery's <img>
  // resolves to.
  img.srcset = buildSrcSet(url);

  const release = () => inFlightImages.delete(img);
  img.onload = () => {
    // currentSrc is the candidate the browser actually chose and finished
    // downloading — the same string ImageGallery records for its own loads,
    // and the only thing its seeding lookup can match.
    loadedUrlCache.add(img.currentSrc);
    release();
  };
  img.onerror = release;
  inFlightImages.add(img);
}

// A card without images still counts toward the cards in view; it just has nothing to warm.
function warmCards(cards: { images: { url: string; alt: string }[] }[]) {
  for (const card of cards) {
    if (!card.images.length) continue;
    const sizes = gallerySizes(card.images);
    for (const image of card.images) {
      warmImage(image.url, sizes);
    }
  }
}

type IndexCards = { items: readonly { slug: string }[]; images: Record<string, string> }
// Each index page's cards, as its config lists them (pages/*IndexPage.tsx).
const INDEX_CARDS: Record<SectionKey, IndexCards> = {
  walkthroughs: { items: WALKTHROUGHS, images: WALKTHROUGH_IMAGES },
  levels: { items: LEVELS, images: LEVEL_IMAGES },
  collectibles: { items: COLLECTIBLES, images: COLLECTIBLE_IMAGES },
  upgrades: { items: UPGRADES, images: UPGRADE_IMAGES },
  cosmetics: { items: COSMETICS, images: COSMETIC_IMAGES },
}

// Sections with images only, as walkthroughLandingSections gives them.
function warmSections(sections: Walkthrough['content']) {
  for (const section of sections) {
    const sizes = gallerySizes(section.images);
    for (const image of section.images) {
      warmImage(image.url, sizes);
    }
  }
}

export function usePrefetch() {
  const queryClient = useQueryClient()

  // Query keys below must byte-match useCollectibles/useWalkthroughs — keys are
  // the cache identity, so drift means prefetch warms dead entries and hover
  // prefetching silently stops working.
  const prefetchLevel = async (levelName: string, anchor?: string) => {
    const queryKey = ['level-collectibles', levelName] as const;
    await queryClient.prefetchQuery({
      queryKey,
      queryFn: () => api.getLevelCollectibles(levelName),
    })
    const data = queryClient.getQueryData<LocationWithCollectibles[]>(queryKey);
    // What the link lands on: the section or card its anchor names, or the page's top.
    if (data) warmCards(levelLandingCards(data, anchor));
  }

  const prefetchCollectiblesByType = async (typeName: string, category: string = 'collectibles', anchor?: string) => {
    const queryKey = ['type-collectibles', category, typeName] as const;
    await queryClient.prefetchQuery({
      queryKey,
      queryFn: () => {
        if (category === 'upgrades') {
          return api.getUpgradesByType(typeName);
        }
        if (category === 'cosmetics') {
          return api.getCosmeticsByType(typeName);
        }
        return api.getCollectiblesByType(typeName);
      },
    })
    const data = queryClient.getQueryData<LevelWithLocations[]>(queryKey);
    if (data) warmCards(typeLandingCards(data, anchor));
  }

  const prefetchWalkthroughsByType = (type: string) => {
    void queryClient.prefetchQuery({
      queryKey: ['walkthroughs', 'type', type],
      queryFn: () => api.getWalkthroughsByType(type),
    })
  }

  const prefetchWalkthroughBySlug = async (type: string, slug: string, anchor?: string) => {
    // A comment lands at the page's end, beside the previous and next links this list fills.
    if (isCommentAnchor(anchor)) prefetchWalkthroughsByType(type);
    const queryKey = ['walkthrough', type, slug] as const;
    await queryClient.prefetchQuery({
      queryKey,
      queryFn: () => api.getWalkthroughBySlug(type, slug),
    })
    const data = queryClient.getQueryData<Walkthrough>(queryKey);
    if (data) warmSections(walkthroughLandingSections(data, anchor));
  }

  // A thread, under the query CommentSection reads, for a link to one of its comments.
  const prefetchComments = (contentType: string, contentId: number) => {
    void queryClient.prefetchQuery(commentsQuery(contentType, contentId))
  }

  // An index page shows nothing but its cards, all near its top, so it loads every card's image.
  const prefetchIndex = (section: SectionKey) => {
    const { items, images } = INDEX_CARDS[section]
    for (const { slug } of items) {
      if (images[slug]) warmImage(images[slug], INDEX_CARD_SIZES)
    }
  }

  return {
    prefetchLevel,
    prefetchCollectiblesByType,
    prefetchWalkthroughsByType,
    prefetchWalkthroughBySlug,
    prefetchComments,
    prefetchIndex,
  }
}