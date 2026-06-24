import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, Channel, System } from './model';
import { CURRENT_MODEL_VERSION } from './model';

function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'apim', seed: 1,
    messageTypes: [{ id: 'mt', entity: 'member', action: 'read', intent: 'document', attributes: {} }],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function apim(id: string, backend: string, requestRate: number, backendErrorRate = 0): Channel {
  return { id, name: id, resourceType: 'apim', backend, requestRate, backendErrorRate, capacity: 0, maxDeliveryCount: 0 };
}
function run(e: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) e.tick(step);
}

describe('APIM — synchronous request/reply', () => {
  it('serves requests against a healthy backend', () => {
    const dna: System = { id: 'DNA', name: 'DNA', kind: 'core-banking', produces: [], consumes: [] };
    const e = new Engine(model({ channels: [apim('gw', 'DNA', 10)], systems: [dna] }));
    run(e, 5);
    const s = e.apimStats('gw');
    expect(s.requests).toBeGreaterThan(40);
    expect(s.success).toBe(s.requests);
    expect(s.timeouts).toBe(0);
  });

  it('times out requests when the backend is down', () => {
    const dna: System = { id: 'DNA', name: 'DNA', kind: 'core-banking', produces: [], consumes: [], down: true };
    const e = new Engine(model({ channels: [apim('gw', 'DNA', 10)], systems: [dna] }));
    run(e, 3);
    const s = e.apimStats('gw');
    expect(s.timeouts).toBeGreaterThan(0);
    expect(s.success).toBe(0);
    expect(e.alerts().some((a) => a.nodeId === 'gw')).toBe(true);
  });

  it('returns 5xx at the configured backend error rate', () => {
    const dna: System = { id: 'DNA', name: 'DNA', kind: 'core-banking', produces: [], consumes: [] };
    const e = new Engine(model({ channels: [apim('gw', 'DNA', 20, 0.3)], systems: [dna] }));
    run(e, 5);
    const s = e.apimStats('gw');
    expect(s.errors).toBeGreaterThan(0);
    expect(s.success).toBeGreaterThan(0);
    expect(s.requests).toBe(s.success + s.errors + s.timeouts);
  });

  it('recovers when the backend comes back up', () => {
    const dna: System = { id: 'DNA', name: 'DNA', kind: 'core-banking', produces: [], consumes: [], down: true };
    const e = new Engine(model({ channels: [apim('gw', 'DNA', 10)], systems: [dna] }));
    run(e, 2);
    expect(e.apimStats('gw').success).toBe(0);
    dna.down = false;
    run(e, 2);
    expect(e.apimStats('gw').success).toBeGreaterThan(0);
  });
});
