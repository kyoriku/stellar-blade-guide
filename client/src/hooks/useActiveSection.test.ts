import { describe, expect, it } from 'vitest';
import { bandPlace, bandRootMargin, nextLight, shortBelow } from './useActiveSection';

// A margin every engine accepts: whole px from 0 up, then the fixed sides.
const ACCEPTED = /^(0|-[1-9]\d*)px 0px -80% 0px$/;
// The same in a short window, whose bottom is a share of either sign in plain decimals: never "--",
// an exponent, "Infinity%" or "NaN%".
const ACCEPTED_SHORT = /^(0|-[1-9]\d*)px 0px (-80%|-?(0|[1-9]\d*)(\.\d+)?%) 0px$/;

describe('bandRootMargin', () => {
  it('keeps a whole band top as it is', () => {
    expect(bandRootMargin(80)).toBe('-80px 0px -80% 0px');
    expect(bandRootMargin(100)).toBe('-100px 0px -80% 0px');
    expect(bandRootMargin(60)).toBe('-60px 0px -80% 0px');
  });

  it('rounds a fraction up, as Chromium applies one', () => {
    expect(bandRootMargin(79.4)).toBe('-80px 0px -80% 0px');
    expect(bandRootMargin(80.6)).toBe('-81px 0px -80% 0px');
    expect(bandRootMargin(0.5)).toBe('-1px 0px -80% 0px');
    expect(bandRootMargin(1e-7)).toBe('-1px 0px -80% 0px');
  });

  it('starts the band at the top for a top of 0 or less, never printing "--"', () => {
    for (const top of [0, -0, -1e-7, -0.5, -20, -1920.75]) {
      expect(bandRootMargin(top)).toBe('0px 0px -80% 0px');
    }
  });

  it('starts the band at the top for a top that is no number', () => {
    for (const top of [NaN, Infinity, -Infinity]) {
      expect(bandRootMargin(top)).toBe('0px 0px -80% 0px');
    }
  });

  // 33554443: a bar at Chromium's and WebKit's layout cap (33554428px) plus 1rem less a pixel.
  it('gives a margin every engine accepts, whatever the bar measured', () => {
    for (const top of [0, 1e-7, 0.5, 15, 79.999999, 80, 80.0000001, 112.328125, 4000001, 33554443, -15, NaN]) {
      expect(bandRootMargin(top)).toMatch(ACCEPTED);
    }
  });

  it('keeps a fifth in a window tall enough for it to reach 2rem below the top', () => {
    expect(bandRootMargin(80, 560)).toBe('-80px 0px -80% 0px');
    expect(bandRootMargin(80, 844)).toBe('-80px 0px -80% 0px');
    expect(bandRootMargin(80, 900)).toBe('-80px 0px -80% 0px');
    expect(bandRootMargin(80, 100000)).toBe('-80px 0px -80% 0px');
    expect(bandRootMargin(100, 700, 20)).toBe('-100px 0px -80% 0px');
    expect(bandRootMargin(62.5, 440, 12.5)).toBe('-63px 0px -80% 0px');
  });

  it('ends the band 2rem below its top in a shorter window, as a share of its height', () => {
    expect(bandRootMargin(80, 559)).toBe('-80px 0px -79.96422182468694% 0px');
    expect(bandRootMargin(80, 480)).toBe('-80px 0px -76.66666666666667% 0px');
    expect(bandRootMargin(80, 430)).toBe('-80px 0px -73.95348837209302% 0px');
    expect(bandRootMargin(80, 390)).toBe('-80px 0px -71.28205128205128% 0px');
    expect(bandRootMargin(80, 375)).toBe('-80px 0px -70.13333333333333% 0px');
    expect(bandRootMargin(80, 320)).toBe('-80px 0px -65% 0px');
    expect(bandRootMargin(80, 300)).toBe('-80px 0px -62.666666666666664% 0px');
    expect(bandRootMargin(100, 699, 20)).toBe('-100px 0px -79.97138769670958% 0px');
    expect(bandRootMargin(100, 580, 20)).toBe('-100px 0px -75.86206896551724% 0px');
    expect(bandRootMargin(62.5, 439, 12.5)).toBe('-63px 0px -79.95444191343964% 0px');
  });

  it('puts that edge on a whole pixel past a fractional top, rem or height', () => {
    expect(bandRootMargin(79.4, 390)).toBe('-80px 0px -71.28205128205128% 0px');
    expect(bandRootMargin(80, 390.7)).toBe('-80px 0px -71.28205128205128% 0px');
    expect(bandRootMargin(80, 400, 13.3)).toBe('-80px 0px -73.25% 0px');
    expect(bandRootMargin(62.5, 400, 12.5)).toBe('-63px 0px -78% 0px');
  });

  // A share of the whole-px height ends the band exactly at the edge: 112, 140 and 88px.
  it('ends the band at the edge at every short height', () => {
    for (const [top, rem, edge] of [[80, 16, 112], [100, 20, 140], [62.5, 12.5, 88]]) {
      for (let height = 1; height < shortBelow(top, rem); height++) {
        const share = / (-?[\d.]+)% 0px$/.exec(bandRootMargin(top, height, rem));
        expect(share, `a share at ${height}px`).not.toBeNull();
        expect(Math.abs(height * (1 + Number(share![1]) / 100) - edge)).toBeLessThanOrEqual(1e-9);
      }
    }
  });

  it('reaches below the window when the window is shorter than the band', () => {
    expect(bandRootMargin(80, 112)).toBe('-80px 0px 0% 0px');
    expect(bandRootMargin(80, 100)).toBe('-80px 0px 12% 0px');
    expect(bandRootMargin(80, 1)).toBe('-80px 0px 11100% 0px');
  });

  it('keeps 2rem below a band that starts at the top', () => {
    expect(bandRootMargin(-20, 100)).toBe('0px 0px -68% 0px');
    expect(bandRootMargin(NaN, 100)).toBe('0px 0px -68% 0px');
    expect(bandRootMargin(-20, 300)).toBe('0px 0px -80% 0px');
  });

  it('keeps a fifth for a height that is no size', () => {
    for (const height of [0, -0, -1, -390, NaN, Infinity, -Infinity]) {
      expect(bandRootMargin(80, height)).toBe('-80px 0px -80% 0px');
    }
  });

  // Under 1px the share would divide by 0.
  it('keeps a fifth for a height under a pixel, never printing "Infinity%" or "NaN%"', () => {
    for (const height of [0.999, 0.5, 1e-7, 0, -0, -0.5, -1, NaN]) {
      expect(bandRootMargin(80, height)).toBe('-80px 0px -80% 0px');
      expect(bandRootMargin(100, height, 20)).toBe('-100px 0px -80% 0px');
      expect(bandRootMargin(-20, height)).toBe('0px 0px -80% 0px');
    }
  });

  it('takes a rem that is no size as 16px', () => {
    for (const rem of [NaN, 0, -16, Infinity, -Infinity]) {
      expect(bandRootMargin(80, 390, rem)).toBe('-80px 0px -71.28205128205128% 0px');
      expect(bandRootMargin(80, 560, rem)).toBe('-80px 0px -80% 0px');
    }
  });

  it('gives a short window a margin every engine accepts too', () => {
    for (const top of [0, 1e-7, 0.5, 15, 79.999999, 80, 80.0000001, 112.328125, 4000001, 33554443, -15, NaN]) {
      for (const height of [0, 0.5, 0.999, 1, 79, 111, 111.5, 112, 113, 200, 390, 559, 559.9, 560, 844, 900, 33554428, NaN, Infinity]) {
        for (const rem of [16, 12.5, 20, 13.3, 0.4, 0, -16, NaN, Infinity]) {
          expect(bandRootMargin(top, height, rem)).toMatch(ACCEPTED_SHORT);
        }
      }
    }
  });
});

describe('shortBelow', () => {
  it('is five times the short edge, so a fifth reaches it there', () => {
    expect(shortBelow(80)).toBe(560);
    expect(shortBelow(100, 20)).toBe(700);
    expect(shortBelow(63, 12.5)).toBe(440);
    expect(shortBelow(62.5, 12.5)).toBe(440);
    expect(shortBelow(80, 13.3)).toBe(535);
    expect(shortBelow(120, 24)).toBe(840);
  });

  it('takes a top of 0 or no number as 0, and a rem that is no size as 16px', () => {
    expect(shortBelow(-20)).toBe(160);
    expect(shortBelow(NaN, NaN)).toBe(160);
    expect(shortBelow(80, 0)).toBe(560);
  });

  // A share ends in "% 0px" too, so the short side is told by what it isn't.
  it('agrees with the margin at its own threshold', () => {
    for (const [top, rem] of [[80, 16], [100, 20], [120, 24], [63, 12.5], [62.5, 12.5], [80, 13.3], [67, 13.3]]) {
      const threshold = shortBelow(top, rem);
      expect(bandRootMargin(top, threshold, rem)).toMatch(/ -80% 0px$/);
      expect(bandRootMargin(top, threshold - 1, rem)).not.toMatch(/ -80% 0px$/);
      expect(bandRootMargin(top, threshold - 1, rem)).toMatch(ACCEPTED_SHORT);
    }
  });
});

describe('nextLight', () => {
  it('takes an id as it is, a clear included', () => {
    expect(nextLight('a', 'b')).toBe('b');
    expect(nextLight('a', 'a')).toBe('a');
    expect(nextLight('a', '')).toBe('');
    expect(nextLight('', 'a')).toBe('a');
  });

  it('keeps a light on either element beside a gap', () => {
    // Scrolled past the end of the one above, or back up past the top of the one below.
    expect(nextLight('a', { above: 'a', below: 'b' })).toBe('a');
    expect(nextLight('b', { above: 'a', below: 'b' })).toBe('b');
  });

  it('moves any other light to the element above the gap', () => {
    expect(nextLight('z', { above: 'a', below: 'b' })).toBe('a');
    expect(nextLight('c', { above: 'b', below: 'd' })).toBe('b');
    expect(nextLight('', { above: 'a', below: 'b' })).toBe('a');
  });

  it('below the last element lights the last, never nothing', () => {
    expect(nextLight('z', { above: 'z', below: '' })).toBe('z');
    expect(nextLight('y', { above: 'z', below: '' })).toBe('z');
    expect(nextLight('', { above: 'z', below: '' })).toBe('z');
  });
});

describe('bandPlace', () => {
  // As the hook reads an element: its id and its box, from the window's top.
  const el = (id: string, top: number, bottom: number) =>
    ({ id, getBoundingClientRect: () => ({ top, bottom, height: bottom - top }) }) as unknown as Element;

  it('names the gap the band rests in, and the element above it', () => {
    expect(bandPlace([el('a', -400, 72), el('b', 120, 700)], 80, 112)).toEqual({ at: 'a', gap: { above: 'a', below: 'b' } });
  });

  it('finds no gap while an element touches the band, an edge counting as the observer counts it', () => {
    expect(bandPlace([el('a', -400, 80), el('b', 128, 700)], 80, 112)).toEqual({ at: 'a', gap: null });
    expect(bandPlace([el('a', -400, 40), el('b', 112, 700)], 80, 112)).toEqual({ at: 'a', gap: null });
    // A tall band left with only the lower of two sections in it, so a light on the upper one stays.
    expect(bandPlace([el('a', -400, 70), el('b', 148, 700)], 80, 180)).toEqual({ at: 'b', gap: null });
  });

  it('past the last element, finds a gap with nothing below it', () => {
    expect(bandPlace([el('a', -900, -400), el('b', -352, 40)], 80, 112)).toEqual({ at: 'b', gap: { above: 'b', below: '' } });
  });

  it('above the first element, finds nothing at the band', () => {
    expect(bandPlace([el('a', 200, 700), el('b', 748, 1200)], 80, 112)).toEqual({ at: '', gap: { above: '', below: 'a' } });
  });

  it('leaves out an element with no height, and gives a tie to the later one', () => {
    expect(bandPlace([el('a', -400, 72), el('hidden', 90, 90), el('b', 120, 700)], 80, 112))
      .toEqual({ at: 'a', gap: { above: 'a', below: 'b' } });
    // An A-Z card over the wrapper that starts with it.
    expect(bandPlace([el('wrap', 90, 2000), el('card', 90, 400)], 80, 112)).toEqual({ at: 'card', gap: null });
  });
});
