import { describe, expect, it } from 'vitest';
import { litId, type Mark, type View } from './useActiveSection';

// Three sections 500px apart, landing 16px below an 81px bar, in an 800px window (a fifth is 160).
const marks: Mark[] = [
  { id: 'a', top: 1000, gap: 16 },
  { id: 'b', top: 1500, gap: 16 },
  { id: 'c', top: 2000, gap: 16 },
];
const at = (top: number, height = 800, atEnd = false): View =>
  ({ top, navBottom: top + 81, fifth: top + height / 5, atEnd });

describe('litId', () => {
  it('lights nothing above the first section', () => {
    expect(litId(marks, at(0))).toBe('');
    expect(litId(marks, at(838))).toBe('');
  });

  it('lights a section once its top reaches a fifth of the way down', () => {
    expect(litId(marks, at(840))).toBe('a');
    expect(litId(marks, at(1338))).toBe('a');
    expect(litId(marks, at(1340))).toBe('b');
  });

  it("lights the section a jump lands, with a pixel's grace for rounding", () => {
    // A jump puts b's top at the bar plus its gap: 97px down.
    expect(litId(marks, at(1500 - 97))).toBe('b');
    expect(litId(marks, at(1500 - 97 - 0.6))).toBe('b');
  });

  it('keeps the section above lit while the next one sits in the gap below it', () => {
    expect(litId(marks, at(1200))).toBe('a');
  });

  it('uses the landing line where a short window puts a fifth above it', () => {
    // 390px tall: a fifth is 78, above the landing line at 97.
    expect(litId(marks, at(1500 - 97, 390))).toBe('b');
    expect(litId(marks, at(1500 - 99, 390))).toBe('a');
  });

  it("lights the last section at the page's end, whatever reaches the line", () => {
    expect(litId(marks, at(1700, 800, true))).toBe('c');
  });

  it('lights nothing with nothing to watch', () => {
    expect(litId([], at(1000, 800, true))).toBe('');
  });

  it('lights the last of elements that share a top, in page order', () => {
    // A–Z: the one section and its first card start together; the card is lit.
    const az: Mark[] = [{ id: 'section', top: 1000, gap: 16 }, { id: 'card', top: 1000, gap: 16 }];
    expect(litId(az, at(1000 - 97))).toBe('card');
  });
});
