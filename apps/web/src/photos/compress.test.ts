import { describe, expect, it } from 'vitest';
import { fitWithin } from './compress.js';

describe('fitWithin (spec section 6: 1600 px long edge)', () => {
  it('scales the long edge down to 1600 and keeps the aspect ratio', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(1080, 1920)).toEqual({ width: 900, height: 1600 });
  });

  it('never scales small pictures up', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });
});
