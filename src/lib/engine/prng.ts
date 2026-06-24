/**
 * Deterministic, seedable PRNG (mulberry32).
 *
 * The whole simulator is deterministic: given the same model + seed + tick
 * schedule, it produces identical runs. That makes the engine unit-testable
 * (no flaky probabilistic assertions) and makes a recorded scenario perfectly
 * reproducible for inspection — which is the entire point of a modeling tool.
 *
 * We deliberately avoid Math.random() anywhere in the engine.
 */
export class Prng {
  private state: number;

  constructor(seed: number) {
    // Coerce to a 32-bit unsigned integer so any seed is valid.
    this.state = seed >>> 0;
  }

  /** Next float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** True with probability p (p<=0 never, p>=1 always). */
  chance(p: number): boolean {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.next() < p;
  }
}
