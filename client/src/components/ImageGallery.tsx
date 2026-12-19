import { useState, useRef, useMemo, memo } from 'react'
import { type CollectibleImage } from '../services/api'
import { ZoomIn, Image as ImageIcon } from 'lucide-react'
import { loadedUrlCache } from '../utils/imageCache'
import { thumbnailUrl, buildSrcSet, predictRenderedWidth, gallerySizes, isValidGalleryImage } from '../utils/image'
import type { ImageClickHandler } from '../hooks/usePageLightbox'
import { useImageRelease } from '../hooks/useImageRelease'
import TieredTitle from './TieredTitle'

interface ImageGalleryProps {
  images: CollectibleImage[];
  /** Names this gallery to the page's lightbox: see GallerySource in hooks/usePageLightbox. */
  galleryKey: number;
  /** Called with galleryKey and the clicked thumbnail's position among the images shown. */
  onImageClick?: ImageClickHandler;
  /**
   * The gallery where the page opens (priorityIndex in utils/pageAnchors.ts).
   * Every image in it loads eagerly and paints at full opacity over its own
   * skeleton; the first also gets fetchpriority="high". Opt-in per gallery,
   * because callers render one gallery per item and only that one is worth
   * prioritizing.
   */
  priority?: boolean;
}

function ImageGallery({ images = [], galleryKey, onImageClick, priority = false }: ImageGalleryProps) {
  // Each loaded image's id, with the opacity its backdrop's pulse had reached at the load. One
  // seeded from the cache never pulsed, so it holds 1, where the pulse starts.
  const [loadedImages, setLoadedImages] = useState<Map<number, number>>(() => {
    const validCount = images.filter(isValidGalleryImage).length;
    if (!validCount) return new Map<number, number>();
    const predictedWidth = predictRenderedWidth(validCount, window.innerWidth, window.devicePixelRatio);
    const cached = new Map<number, number>();
    images.forEach(img => {
      if (isValidGalleryImage(img) && loadedUrlCache.has(thumbnailUrl(img.url, predictedWidth))) {
        cached.set(img.id, 1);
      }
    });
    return cached;
  });

  const [hoveredImage, setHoveredImage] = useState<number | null>(null);

  // Each image's files, set by useImageRelease rather than React, which on a touch screen takes
  // them away while the image is far off screen.
  const rootRef = useRef<HTMLDivElement>(null);
  const files = useMemo(() => {
    const valid = images.filter(isValidGalleryImage);
    return valid.map(image => ({
      src: thumbnailUrl(image.url, valid.length === 1 ? 1200 : 960),
      srcset: buildSrcSet(image.url),
    }));
  }, [images]);
  useImageRelease(rootRef, files);

  // Takes the element, not the event: React nulls SyntheticEvent.currentTarget
  // once the listener returns, so it has to be captured before the first await.
  const handleImageLoad = async (imageId: number, img: HTMLImageElement) => {
    loadedUrlCache.add(img.currentSrc);
    // `load` means the bytes arrived; decode() means a frame is ready to paint.
    // Waiting for the second is what keeps the backdrop underneath a picture
    // rather than underneath an empty box, and what spends the lazy fade on the
    // image. A rejection falls back to bytes-arrived — decode is an
    // optimisation, never a gate, since gating on it would leave an
    // undecodable-but-complete image pulsing forever.
    try { await img.decode(); } catch { /* fall back to bytes-arrived */ }
    // Read here, not in the updater, which StrictMode runs twice.
    const backdrop = img.closest('button')?.querySelector('[data-backdrop]');
    const opacity = backdrop ? Number.parseFloat(getComputedStyle(backdrop).opacity) : 1;
    const frozen = Number.isFinite(opacity) ? opacity : 1;
    // First write wins, so an image seeded from loadedUrlCache whose real load
    // event lands later does not re-render the whole gallery.
    setLoadedImages(prev => (prev.has(imageId) ? prev : new Map(prev).set(imageId, frozen)));
  };

  // The page's lightbox builds this gallery's slides with the same filter, so a
  // thumbnail's index here is the position its click reports.
  const validImages = images.filter(isValidGalleryImage);

  if (!validImages.length) return null;

  const isSingle = validImages.length === 1;
  const sizes = gallerySizes(images);

  return (
    <div ref={rootRef} className={`grid gap-3 ${isSingle ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
      {validImages.map((image, idx) => {
        const frozenOpacity = loadedImages.get(image.id);
        const isLoaded = frozenOpacity !== undefined;
        const eager = priority;
        const highPriority = priority && idx === 0;
        const shown = isLoaded || eager;

        return (
          // A real button, so the tile takes focus and opens from the keyboard, named
          // by its image's alt. w-full and text-left keep the div's width and the
          // caption's alignment against a button's defaults. Focus wears the site's
          // ring (index.css).
          <button
            type="button"
            key={image.id}
            className="group relative aspect-video w-full overflow-hidden rounded-lg text-left cursor-pointer"
            onClick={() => onImageClick?.(galleryKey, idx)}
            onMouseEnter={() => setHoveredImage(image.id)}
            onMouseLeave={() => setHoveredImage(null)}
          >
            {/* RULE: the skeleton having no z-10 and the img having `relative`
                are ONE change. Never ship either half alone. Tailwind preflight
                makes the img display:block, so at opacity 1 it paints below a
                positioned z-auto sibling — `relative` is what lifts it above
                this backdrop, and z-10 is what would put the backdrop back on
                top. Drop either half and every lazy image on the site is buried
                under a gray rectangle. No new z-index is involved:
                position:relative with z-index:auto creates no stacking context,
                so the image still paints below fixed chrome like the mobile TOC.

                The backdrop never unmounts — that is what guarantees no frame
                can show an empty box, rather than relying on load timing. On
                load the pulse gives way to the opacity it had reached, so it
                freezes where it is instead of snapping brighter. It must not
                stay on paused: WebKit composites an element whose infinite
                opacity animation is paused, and the image above it for overlap,
                which keeps every loaded image's decoded bitmap in a layer of its
                own and ran iPhones out of memory on long pages. */}
            <div
              data-backdrop
              className={`absolute inset-0 ${isLoaded ? '' : 'animate-pulse '}rounded-lg bg-gray-700 flex items-center justify-center`}
              style={isLoaded ? { opacity: frozenOpacity } : undefined}
            >
              {!isLoaded && <ImageIcon className="w-10 h-10 text-gray-600" />}
            </div>

            <img
              sizes={sizes}
              alt={image.alt}
              className={`relative w-full h-full object-cover transition-opacity duration-300 ${shown ? 'opacity-100' : 'opacity-0'}`}
              onLoad={(e) => void handleImageLoad(image.id, e.currentTarget)}
              loading={eager ? 'eager' : 'lazy'}
              fetchPriority={highPriority ? 'high' : undefined}
            />

            {/* Hidden from screen readers: the caption repeats the alt, the button's name. */}
            {isLoaded && (
              <div aria-hidden="true">
                <div className={`absolute inset-0 bg-linear-to-t from-black/30 via-transparent to-transparent transition-opacity duration-200 ${hoveredImage === image.id ? 'opacity-100' : 'opacity-0'}`}>
                  <div className="absolute top-3 right-3">
                    <ZoomIn className={`w-5 h-5 text-gray-100 drop-shadow-lg transition-opacity duration-200 ${hoveredImage === image.id ? 'opacity-100' : 'opacity-0'}`} />
                  </div>
                  <div className={`absolute bottom-0 left-0 right-0 p-4 transition-opacity duration-200 ${hoveredImage === image.id ? 'opacity-100' : 'opacity-0'}`}>
                    <p className="text-gray-100 text-sm font-medium drop-shadow-lg">
                      <TieredTitle text={image.alt} />
                    </p>
                  </div>
                </div>
                <div className={`absolute inset-0 rounded-lg border transition-colors duration-200 ${hoveredImage === image.id ? 'border-gray-700' : 'border-transparent'}`} />
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}

// Memoized because a progress toggle legitimately re-renders every section —
// isCompleted/isToggling change identity to repaint one checkbox — and without
// this each of those rebuilds every gallery on the page, about 200 on Wasteland
// with some 450 buildSrcSet strings among them. All four props are stable at
// every call site (images is the query's own array, or WalkthroughContent's
// memoized list; galleryKey a number; usePageLightbox's onImageClick keeps one
// identity), so the default shallow compare is enough.
export default memo(ImageGallery);