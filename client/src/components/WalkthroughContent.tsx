import { useMemo } from 'react'
import { type WalkthroughContent as WalkthroughContentType } from '../services/api'
import { Lightbulb, AlertTriangle, Skull } from 'lucide-react'
import ImageGallery from './ImageGallery'
import { parseDescription } from '../utils/parseDescription'
import { textBlocks } from '../utils/textBlocks'
import type { ImageClickHandler } from '../hooks/usePageLightbox'

interface WalkthroughContentProps {
  content: WalkthroughContentType;
  /** This section's index in the walkthrough, which names its gallery to the lightbox. */
  galleryKey: number;
  onImageClick: ImageClickHandler;
  /** Whether this section's gallery is the one the page loads first (ImageGallery's `priority`). */
  priority?: boolean;
}

function WalkthroughContent({ content, galleryKey, onImageClick, priority }: WalkthroughContentProps) {
  // Each image's id is its position in the section: ImageGallery keys its tiles,
  // and their loaded and hover state, by id, and a hand-written order could
  // repeat. Memoized on the section's images, so memo(ImageGallery) bails out
  // when this section re-renders, as it does on every scroll-spy change.
  const galleryImages = useMemo(() => content.images.map((img, index) => ({
    id: index,
    url: img.url,
    alt: img.alt,
    order: img.order
  })), [content.images]);

  return (
    <article className="relative bg-secondary rounded-lg p-3 md:p-6 border border-gray-800">
      <div className="relative">
        {content.section_title && (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            {/* Focusable, so a link that lands on this section can hand focus here (useHashJump).
                An h2 beside Objectives and Rewards, as its larger type shows it. */}
            <h2 tabIndex={-1} className="text-xl font-semibold text-gray-100 leading-tight flex items-center gap-2">
              {content.is_boss && <Skull className="w-5 h-5 text-red-400" />}
              {content.section_title}
            </h2>
            {content.level && (
              <p className="w-full sm:w-auto text-sm text-gray-300 mt-1 sm:mt-0 pl-2 border-l border-gray-600">
                {content.level}
                {content.location && content.location !== content.level && (
                  <> <span className="text-cyan-600">·</span> {content.location}</>
                )}
              </p>
            )}
          </div>
        )}

        <div className="space-y-4 mb-4">
          {textBlocks(content.text).map((block, idx) => {
            if (block.kind === 'list') {
              return (
                <ul key={idx} className="space-y-1.5">
                  {block.items.map((item, lineIdx) => (
                    <li key={lineIdx} className="flex gap-2 text-gray-300 leading-relaxed">
                      <span className="text-cyan-400 font-bold">•</span>
                      <span className="flex-1">{parseDescription(item)}</span>
                    </li>
                  ))}
                </ul>
              );
            }

            return (
              <p key={idx} className="text-gray-300 leading-relaxed">
                {parseDescription(block.text)}
              </p>
            );
          })}
        </div>

        {content.tip && (
          <div className="flex gap-3 p-3 rounded-lg bg-cyan-500/10 border border-cyan-500/30 mb-4">
            <Lightbulb className="w-5 h-5 text-cyan-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1 text-cyan-200 text-sm leading-relaxed space-y-2">
              {textBlocks(content.tip).map((block, idx) => {
                if (block.kind === 'list') {
                  return (
                    <ul key={idx} className="space-y-1">
                      {block.items.map((item, lineIdx) => (
                        <li key={lineIdx} className="flex gap-2">
                          <span className="text-blue-400 font-bold">•</span>
                          <span className="flex-1">{parseDescription(item)}</span>
                        </li>
                      ))}
                    </ul>
                  );
                }

                return <p key={idx}>{parseDescription(block.text)}</p>;
              })}
            </div>
          </div>
        )}

        {content.warning && (
          <div className="flex gap-3 p-3 rounded-lg bg-orange-500/10 border border-orange-500/30 mb-4">
            <AlertTriangle className="w-5 h-5 text-orange-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1 text-orange-200 text-sm leading-relaxed space-y-2">
              {textBlocks(content.warning).map((block, idx) => {
                if (block.kind === 'list') {
                  return (
                    <ul key={idx} className="space-y-1">
                      {block.items.map((item, lineIdx) => (
                        <li key={lineIdx} className="flex gap-2">
                          <span className="text-orange-400 font-bold">•</span>
                          <span className="flex-1">{parseDescription(item)}</span>
                        </li>
                      ))}
                    </ul>
                  );
                }

                return <p key={idx}>{parseDescription(block.text)}</p>;
              })}
            </div>
          </div>
        )}

        {content.is_boss && content.boss_info && (
          <div className="mb-4 p-4 bg-tertiary rounded-lg border border-red-700/50">
            <div className="flex items-center gap-2 mb-3">
              <Skull className="w-5 h-5 text-red-400" />
              <h3 className="font-semibold text-white">{content.boss_info.name}</h3>
              {content.boss_info.balance_diamonds && (
                <span className="text-sm text-gray-400 ml-auto">
                  {content.boss_info.balance_diamonds} Balance Diamonds
                </span>
              )}
            </div>

            {content.boss_info.key_attacks && content.boss_info.key_attacks.length > 0 && (
              <>
                <p className="text-gray-400 mb-2 text-sm">Key Attacks:</p>
                <ul className="space-y-1.5">
                  {content.boss_info.key_attacks.map((attack, idx) => (
                    <li key={idx} className="flex gap-2 text-gray-300 text-sm">
                      <span className="text-red-400 font-bold">•</span>
                      <span className="flex-1">{attack}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}

        {galleryImages.length > 0 && (
          <ImageGallery
            images={galleryImages}
            galleryKey={galleryKey}
            onImageClick={onImageClick}
            priority={priority}
          />
        )}
      </div>
    </article>
  );
}

export default WalkthroughContent;