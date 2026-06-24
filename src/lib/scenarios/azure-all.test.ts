import { describe, it, expect } from 'vitest';
import { azureAllScenario } from './azure-all';
import { validateModel, lintModel } from '../engine/persistence';
import { Engine } from '../engine/engine';

describe('azure-all showcase scenario', () => {
  it('is structurally valid', () => {
    expect(validateModel(azureAllScenario())).toEqual([]);
  });

  it('runs, conserves messages, and exercises every transport', () => {
    const e = new Engine(azureAllScenario());
    for (let i = 0; i < 600; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
    expect(e.systemStats('crm').consumed).toBeGreaterThan(0); // Service Bus
    expect(e.systemStats('email').consumed).toBeGreaterThan(0); // SB reaction cascade
    expect(e.systemStats('siem').consumed).toBeGreaterThan(0); // Event Grid push
    expect(e.systemStats('databricks').consumed).toBeGreaterThan(0); // Event Hub
    expect(e.systemStats('batch').consumed).toBeGreaterThan(0); // Storage queue
    expect(e.apimStats('member-api').success).toBeGreaterThan(0); // APIM sync
  });

  it('has no lint warnings worth blocking (commands/events placed sanely)', () => {
    // file.received is a command on a storage queue — fine; events on topics — fine
    const warnings = lintModel(azureAllScenario());
    expect(warnings.filter((w) => /command .* topic/.test(w))).toEqual([]);
  });
});
