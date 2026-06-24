import { describe, it, expect } from 'vitest';
import { northwindScenario } from './northwind';
import { validateModel } from '../engine/persistence';
import { Engine } from '../engine/engine';

describe('northwind scenario', () => {
  it('is a structurally valid model', () => {
    expect(validateModel(northwindScenario())).toEqual([]);
  });

  it('runs and conserves messages', () => {
    const e = new Engine(northwindScenario());
    for (let i = 0; i < 600; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
    // all three scenarios actually move traffic
    expect(e.totals().consumed).toBeGreaterThan(0);
    expect(e.systemStats('sys-core').published).toBeGreaterThan(0);
    expect(e.systemStats('sys-siem').consumed).toBeGreaterThan(0);
  });
});
