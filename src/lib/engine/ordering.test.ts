import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, Channel, ProducerBinding } from './model';
import { CURRENT_MODEL_VERSION } from './model';

function channel(id: string, resourceType: Channel['resourceType'], extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function prod(id: string, channelId: string, rate: number, key: string): ProducerBinding {
  return { id, messageTypeId: 'mt', channelId, ratePerSec: rate, payload: { k: { kind: 'static', value: key } } };
}
function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'ordering', seed: 1,
    messageTypes: [{ id: 'mt', entity: 'customer', action: 'updated', intent: 'event', attributes: { k: 'string' } }],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function run(e: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) e.tick(step);
}

describe('ordering detection', () => {
  it('detects out-of-order processing under retries (no session)', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { orderingKey: 'k' })], // retry forever, no DLQ
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [prod('pb', 'q', 10, 'C-1')], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0.5 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 6);
    expect(e.systemStats('C').outOfOrder).toBeGreaterThan(0);
  });

  it('sessions preserve per-key order under retries (single consumer)', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { orderingKey: 'k', session: true })],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [prod('pb', 'q', 10, 'C-1')], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0.5 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 6);
    expect(e.systemStats('C').outOfOrder).toBe(0); // head-of-line retry keeps order
  });

  it('sessions preserve order with competing consumers across keys', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { orderingKey: 'k', session: true })],
      systems: [
        { id: 'Web', name: 'Web', kind: 'p', produces: [prod('pa', 'q', 6, 'CUST-A')], consumes: [] },
        { id: 'Branch', name: 'Branch', kind: 'p', produces: [prod('pb', 'q', 6, 'CUST-B')], consumes: [] },
        { id: 'C1', name: 'C1', kind: 'c', produces: [], consumes: [{ id: 'c1', channelId: 'q', ratePerSec: 30, failureRate: 0.2 }] },
        { id: 'C2', name: 'C2', kind: 'c', produces: [], consumes: [{ id: 'c2', channelId: 'q', ratePerSec: 30, failureRate: 0.2 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 6);
    expect(e.systemStats('C1').outOfOrder + e.systemStats('C2').outOfOrder).toBe(0);
  });

  it('no ordering key => no ordering checks (no false positives)', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')], // no orderingKey
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [prod('pb', 'q', 10, 'C-1')], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0.5 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.systemStats('C').outOfOrder).toBe(0);
  });

  it('raises an ordering alert and conserves messages', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { orderingKey: 'k' })],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [prod('pb', 'q', 10, 'C-1')], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0.5 }] },
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 120; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
    expect(e.alerts().some((a) => a.kind === 'ordering' && a.nodeId === 'C')).toBe(true);
  });
});
