import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, Channel } from './model';
import { CURRENT_MODEL_VERSION } from './model';

function channel(id: string, resourceType: Channel['resourceType'], extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function cg(id: string, parentId: string, extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType: 'event-hub-consumer-group', parentId, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'eh', seed: 1,
    messageTypes: [{ id: 'mt', entity: 'telemetry', action: 'recorded', intent: 'event', attributes: { k: 'string' } }],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function prod(id: string, channelId: string, rate: number, key?: string) {
  return { id, messageTypeId: 'mt', channelId, ratePerSec: rate, payload: key ? { k: { kind: 'static' as const, value: key } } : undefined };
}
function run(e: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) e.tick(step);
}
const conserves = (e: Engine) => { const t = e.totals(); return t.born === t.consumed + t.discarded + t.inFlight; };

describe('Event Hubs — consumer groups', () => {
  it('each consumer group reads the full stream independently', () => {
    const m = model({
      channels: [channel('hub', 'event-hub', { partitionCount: 4 }), cg('analytics', 'hub'), cg('audit', 'hub')],
      systems: [
        { id: 'Src', name: 'Src', kind: 'src', produces: [prod('p', 'hub', 5)], consumes: [] },
        { id: 'Databricks', name: 'Databricks', kind: 'a', produces: [], consumes: [{ id: 'd', channelId: 'analytics', ratePerSec: 50, failureRate: 0 }] },
        { id: 'Audit', name: 'Audit', kind: 'a', produces: [], consumes: [{ id: 'au', channelId: 'audit', ratePerSec: 50, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 100; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
    const published = e.systemStats('Src').published;
    // both groups see (about) the whole stream
    expect(e.systemStats('Databricks').consumed).toBeGreaterThan(published * 0.8);
    expect(e.systemStats('Audit').consumed).toBeGreaterThan(published * 0.8);
    expect(e.totals().born).toBe(published * 2); // fan-out to 2 groups
  });

  it('partition-key ordering via sessions on a consumer group', () => {
    const m = model({
      channels: [channel('hub', 'event-hub'), cg('cg', 'hub', { orderingKey: 'k', session: true })],
      systems: [
        { id: 'Src', name: 'Src', kind: 'src', produces: [prod('p', 'hub', 10, 'P-1')], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'c', channelId: 'cg', ratePerSec: 50, failureRate: 0.4 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 6);
    expect(e.systemStats('C').outOfOrder).toBe(0); // per-partition order preserved
  });
});

describe('Storage Queues — TTL drops', () => {
  it('expired storage-queue messages are dropped (no DLQ)', () => {
    const m = model({
      channels: [channel('sq', 'storage-queue', { ttlSeconds: 2 })],
      systems: [{ id: 'P', name: 'P', kind: 'p', produces: [prod('p', 'sq', 10)], consumes: [] }],
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.totals().discarded).toBeGreaterThan(0);
    expect(e.channelDlqDepth('sq')).toBe(0); // dropped, not dead-lettered
    for (let i = 0; i < 40; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
  });
});
