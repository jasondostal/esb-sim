import { describe, it, expect } from 'vitest';
import { Prng } from './prng';

describe('Prng', () => {
  it('is deterministic for a given seed', () => {
    const a = new Prng(42);
    const b = new Prng(42);
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('produces different sequences for different seeds', () => {
    const a = new Prng(1);
    const b = new Prng(2);
    expect(a.next()).not.toEqual(b.next());
  });

  it('yields floats in [0, 1)', () => {
    const p = new Prng(7);
    for (let i = 0; i < 1000; i++) {
      const v = p.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('chance(0) is always false, chance(1) is always true', () => {
    const p = new Prng(123);
    for (let i = 0; i < 50; i++) {
      expect(p.chance(0)).toBe(false);
      expect(p.chance(1)).toBe(true);
    }
  });

  it('chance(p) converges near p over many trials', () => {
    const p = new Prng(999);
    let hits = 0;
    const trials = 10000;
    for (let i = 0; i < trials; i++) if (p.chance(0.3)) hits++;
    expect(hits / trials).toBeGreaterThan(0.27);
    expect(hits / trials).toBeLessThan(0.33);
  });
});
