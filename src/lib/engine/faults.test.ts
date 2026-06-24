import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, System, Channel } from './model';
import { CURRENT_MODEL_VERSION } from './model';

function channel(id: string, resourceType: Channel['resourceType'], extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function sub(id: string, parentId: string, extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType: 'sb-subscription', parentId, filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'faults', seed: 1,
    messageTypes: [{ id: 'mt1', entity: 'account', action: 'created', intent: 'event', attributes: {} }],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function run(e: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) e.tick(step);
}

describe('faults — poison messages', () => {
  it('a poison producer rate dead-letters everything', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { maxDeliveryCount: 3 })],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 5, poisonRate: 1 }], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    const t = e.totals();
    expect(t.consumed).toBe(0);
    expect(t.deadLettered).toBeGreaterThan(0);
    expect(e.channelDlqDepth('q')).toBe(t.deadLettered);
  });

  it('fireEvent can inject a single poison message that ends in the DLQ', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { maxDeliveryCount: 2 })],
      systems: [{ id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0 }] }],
    });
    const e = new Engine(m);
    e.fireEvent('q', 'mt1', undefined, { poison: true });
    run(e, 2);
    expect(e.totals().consumed).toBe(0);
    expect(e.channelDlqDepth('q')).toBe(1);
  });
});

describe('faults — outage', () => {
  it('a down consumer stops draining → backlog grows', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 10 }], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 100, failureRate: 0 }], down: true },
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.totals().consumed).toBe(0);
    expect(e.channelDepth('q')).toBeGreaterThan(40);
  });

  it('a down producer stops emitting', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [{ id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 10 }], consumes: [], down: true }],
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.totals().born).toBe(0);
  });

  it('toggling a system down mid-run halts its consumption', () => {
    const consumer: System = { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 100, failureRate: 0 }] };
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [{ id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 10 }], consumes: [] }, consumer],
    });
    const e = new Engine(m);
    run(e, 3);
    expect(e.totals().consumed).toBeGreaterThan(0);
    consumer.down = true;
    run(e, 3);
    expect(e.channelDepth('q')).toBeGreaterThan(20);
  });
});

describe('faults — dependency cascade', () => {
  it('a consumer fails when a system it depends on is down', () => {
    const core: System = { id: 'Core', name: 'Core', kind: 'core', produces: [], consumes: [], down: true };
    const m = model({
      channels: [channel('q', 'sb-queue', { maxDeliveryCount: 2 })],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 5 }], consumes: [] },
        { id: 'CRM', name: 'CRM', kind: 'crm', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0, dependsOn: ['Core'] }] },
        core,
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.totals().consumed).toBe(0);
    expect(e.totals().deadLettered).toBeGreaterThan(0);
  });

  it('the same consumer succeeds once the dependency recovers', () => {
    const core: System = { id: 'Core', name: 'Core', kind: 'core', produces: [], consumes: [], down: true };
    const m = model({
      channels: [channel('q', 'sb-queue', { maxDeliveryCount: 5 })],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 5 }], consumes: [] },
        { id: 'CRM', name: 'CRM', kind: 'crm', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0, dependsOn: ['Core'] }] },
        core,
      ],
    });
    const e = new Engine(m);
    run(e, 2);
    expect(e.totals().consumed).toBe(0);
    core.down = false;
    run(e, 3);
    expect(e.totals().consumed).toBeGreaterThan(0);
  });
});

describe('faults — conservation still holds', () => {
  it('conserves messages across poison + outage + dependency faults', () => {
    const core: System = { id: 'Core', name: 'Core', kind: 'core', produces: [], consumes: [], down: true };
    const m = model({
      channels: [
        channel('q', 'sb-queue', { maxDeliveryCount: 2 }),
        channel('t', 'sb-topic'), sub('ts', 't'),
      ],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 8, poisonRate: 0.3 }], consumes: [] },
        { id: 'P2', name: 'P2', kind: 'p', produces: [{ id: 'pb2', messageTypeId: 'mt1', channelId: 't', ratePerSec: 4 }], consumes: [] },
        { id: 'CRM', name: 'CRM', kind: 'crm', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 6, failureRate: 0.1, dependsOn: ['Core'] }] },
        { id: 'X', name: 'X', kind: 'x', produces: [], consumes: [{ id: 'cb2', channelId: 'ts', ratePerSec: 5, failureRate: 0 }], down: true },
        core,
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 300; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
  });
});
