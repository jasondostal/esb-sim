import { describe, it, expect } from 'vitest';
import { accountValidationScenario } from './account-validation';
import { validateModel } from '../engine/persistence';
import { Engine } from '../engine/engine';

describe('account validation scenario', () => {
  it('is structurally valid', () => {
    expect(validateModel(accountValidationScenario())).toEqual([]);
  });

  it('routes validation outcomes to the right handlers and conserves', () => {
    const e = new Engine(accountValidationScenario());
    for (let i = 0; i < 1200; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
    const valid = e.systemStats('archive').consumed;
    const auto = e.systemStats('autocorrect').consumed;
    const exc = e.systemStats('mrm').consumed;
    const core = e.systemStats('dna').consumed;

    // every branch gets traffic
    expect(valid).toBeGreaterThan(0);
    expect(auto).toBeGreaterThan(0);
    expect(exc).toBeGreaterThan(0);
    // distribution: valid (~60%) > autocorrect (~25%) > exception (~15%)
    expect(valid).toBeGreaterThan(auto);
    expect(auto).toBeGreaterThan(exc);
    // auto-corrections are written back to the core
    expect(core).toBeGreaterThan(0);
    expect(core).toBeLessThanOrEqual(auto + 2); // one correction per auto-correct (allow in-flight)
  });
});
