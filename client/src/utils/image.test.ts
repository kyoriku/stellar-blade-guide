import { describe, it, expect } from 'vitest'
import {
  thumbnailUrl,
  ogImageUrl,
  buildSrcSet,
  GALLERY_WIDTHS,
  isValidGalleryImage,
  gallerySizes,
  SINGLE_SIZES,
  GRID_SIZES,
  predictRenderedWidth,
} from './image'

// Fixture must stay in the site/ namespace: the image pipeline's manifest check
// (generate_variants.py) scans all client source for collectibles/walkthroughs
// R2 URLs and treats them as live content references; site/ keys are exempt.
const R2 = 'https://img.stellarbladeguide.com/stellar-blade/site/example.webp'

describe('thumbnailUrl', () => {
  it('inserts the width variant before .webp for R2 URLs', () => {
    expect(thumbnailUrl(R2, 640)).toBe(
      'https://img.stellarbladeguide.com/stellar-blade/site/example-w640.webp',
    )
  })

  it('defaults to the 1200 variant', () => {
    expect(thumbnailUrl(R2)).toContain('-w1200.webp')
  })

  it('passes non-R2 URLs through unchanged', () => {
    const cloudinary = 'https://res.cloudinary.com/demo/avatar.webp'
    expect(thumbnailUrl(cloudinary, 640)).toBe(cloudinary)
  })

  it('passes non-webp R2 URLs through unchanged', () => {
    const png = 'https://img.stellarbladeguide.com/stellar-blade/site/thing.png'
    expect(thumbnailUrl(png, 640)).toBe(png)
  })
})

describe('ogImageUrl', () => {
  it('returns the 1200-wide variant', () => {
    expect(ogImageUrl(R2)).toContain('-w1200.webp')
  })
})

describe('buildSrcSet', () => {
  it('emits one entry per gallery width with width descriptors', () => {
    const entries = buildSrcSet(R2).split(', ')
    expect(entries).toHaveLength(GALLERY_WIDTHS.length)
    GALLERY_WIDTHS.forEach((w, i) => {
      expect(entries[i]).toBe(`${thumbnailUrl(R2, w)} ${w}w`)
    })
  })
})

// url and alt are both required strings on CollectibleImage, so the invalid
// cases are empty strings rather than missing fields — no cast needed.
describe('isValidGalleryImage', () => {
  it('accepts an image with both a url and an alt', () => {
    expect(isValidGalleryImage({ url: R2, alt: 'a camp' })).toBe(true)
  })

  it('rejects an empty alt', () => {
    expect(isValidGalleryImage({ url: R2, alt: '' })).toBe(false)
  })

  it('rejects an empty url', () => {
    expect(isValidGalleryImage({ url: '', alt: 'a camp' })).toBe(false)
  })

  it('rejects both empty', () => {
    expect(isValidGalleryImage({ url: '', alt: '' })).toBe(false)
  })
})

// usePrefetch and ImageGallery both derive `sizes` from this. If they ever
// disagree the prefetch warms a srcset candidate the gallery never requests,
// which is what the shared predicate above exists to prevent.
describe('gallerySizes', () => {
  it('uses the single-image sizes for one valid image', () => {
    expect(gallerySizes([{ url: R2, alt: 'one' }])).toBe(SINGLE_SIZES)
  })

  it('uses the grid sizes for two valid images', () => {
    expect(gallerySizes([
      { url: R2, alt: 'one' },
      { url: R2, alt: 'two' },
    ])).toBe(GRID_SIZES)
  })

  it('counts only renderable images, so an alt-less second image still reads as single', () => {
    expect(gallerySizes([
      { url: R2, alt: 'one' },
      { url: R2, alt: '' },
    ])).toBe(SINGLE_SIZES)
  })

  it('uses the grid sizes for an empty gallery', () => {
    expect(gallerySizes([])).toBe(GRID_SIZES)
  })
})

// The width a sizes string gives at a window width: its first entry whose max-width the window is
// within, as a browser reads it, for the two value shapes the gallery's strings use.
function sizesWidth(sizes: string, viewport: number): number {
  for (const entry of sizes.split(', ')) {
    const m = /^\(max-width: (\d+)px\) (.+)$/.exec(entry)
    const [limit, value] = m ? [Number(m[1]), m[2]] : [Infinity, entry]
    if (viewport > limit) continue
    const calc = /^calc\(100vw - (\d+)px\)$/.exec(value)
    return calc ? viewport - Number(calc[1]) : Number(/^(\d+)px$/.exec(value)![1])
  }
  throw new Error(`no entry for ${viewport}`)
}

// The candidate a browser takes: the smallest whose width covers the slot in device pixels.
const pick = (width: number, dpr: number) => GALLERY_WIDTHS.find(w => w >= width * dpr) ?? GALLERY_WIDTHS[GALLERY_WIDTHS.length - 1]

describe('the gallery sizes on phones', () => {
  it('ask for at most 213px below 640px, so a 3x phone takes the 640w file', () => {
    for (const sizes of [SINGLE_SIZES, GRID_SIZES]) {
      expect(sizesWidth(sizes, 320)).toBe(213)
      expect(sizesWidth(sizes, 390)).toBe(213)
      expect(sizesWidth(sizes, 430)).toBe(213)
      expect(sizesWidth(sizes, 639)).toBe(213)
      expect(sizesWidth(sizes, 261)).toBe(213)
      expect(sizesWidth(sizes, 260)).toBe(212)
      expect(pick(sizesWidth(sizes, 320), 3)).toBe(640)
      expect(pick(sizesWidth(sizes, 390), 3)).toBe(640)
      expect(pick(sizesWidth(sizes, 430), 3)).toBe(640)
      expect(pick(sizesWidth(sizes, 390), 2)).toBe(640)
      // A denser phone still takes the 960w file.
      expect(pick(sizesWidth(sizes, 412), 3.5)).toBe(960)
    }
  })

  it('leave every width from 640px as it was', () => {
    expect([640, 768, 1024, 1280, 1536].map(w => sizesWidth(SINGLE_SIZES, w))).toEqual([592, 696, 664, 920, 1176])
    expect([640, 768, 1024, 1280, 1536].map(w => sizesWidth(GRID_SIZES, w))).toEqual([290, 342, 326, 454, 582])
  })
})

describe('predictRenderedWidth', () => {
  it('names the candidate the sizes strings pick, at every width and density', () => {
    for (let viewport = 240; viewport <= 1920; viewport += 1) {
      for (const dpr of [1, 1.5, 2, 2.625, 3, 3.5, 4]) {
        expect(predictRenderedWidth(1, viewport, dpr), `one image at ${viewport}px, ${dpr}x`).toBe(pick(sizesWidth(SINGLE_SIZES, viewport), dpr))
        expect(predictRenderedWidth(2, viewport, dpr), `two images at ${viewport}px, ${dpr}x`).toBe(pick(sizesWidth(GRID_SIZES, viewport), dpr))
      }
    }
  })

  it('gives a 3x phone the 640w file', () => {
    expect(predictRenderedWidth(1, 390, 3)).toBe(640)
    expect(predictRenderedWidth(4, 430, 3)).toBe(640)
  })
})
