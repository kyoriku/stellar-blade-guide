import { describe, expect, it } from 'vitest';
import { bandRootMargin } from './useActiveSection';

// A margin every engine accepts: whole px from 0 up, then the fixed sides.
const ACCEPTED = /^(0|-[1-9]\d*)px 0px -80% 0px$/;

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
});
