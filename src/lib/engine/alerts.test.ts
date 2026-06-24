import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, Channel } from './model';
import { CURRENT_MODEL_VERSION } from './model';

function channel(id: string, resourceType: Channel['resourceType'], extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'alerts', seed: 1,
    messageTypes: [{ id: 'mt1', entity: 'account', action: 'created', intent: 'event', attributes: {} }],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function run(e: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) e.tick(step);
}
const kinds = (e: Engine) => new Set(e.alerts().map((a) => a.kind));

describe('detection layer', () => {
  it('a healthy, balanced model raises no alerts', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 2 }], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 10, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 8);
    expect(e.alerts()).toEqual([]);
  });

  it('detects a growing backlog (slow consumer)', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 20 }], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 1, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 8);
    expect(kinds(e).has('backlog')).toBe(true);
    expect(e.nodeHealth('q')).toBe('red');
  });

  it('detects DLQ accumulation from poison (intrinsic DLQ)', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { maxDeliveryCount: 2 })],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 5, poisonRate: 1 }], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 4);
    expect(kinds(e).has('dlq')).toBe(true);
    expect(e.nodeHealth('q')).not.toBe('ok');
  });

  it('detects a system outage', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [{ id: 'C', name: 'Core', kind: 'core', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 5, failureRate: 0 }], down: true }],
    });
    const e = new Engine(m);
    run(e, 2);
    expect(kinds(e).has('down')).toBe(true);
    expect(e.nodeHealth('C')).toBe('red');
  });

  it('detects a dependency cascade', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 3 }], consumes: [] },
        { id: 'CRM', name: 'CRM', kind: 'crm', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0, dependsOn: ['Core'] }] },
        { id: 'Core', name: 'Core', kind: 'core', produces: [], consumes: [], down: true },
      ],
    });
    const e = new Engine(m);
    run(e, 2);
    const dep = e.alerts().find((a) => a.kind === 'dependency');
    expect(dep).toBeTruthy();
    expect(dep!.nodeId).toBe('CRM');
    expect(e.nodeHealth('CRM')).toBe('red');
  });

  it('detects capacity drops (data loss)', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { capacity: 10 })],
      systems: [{ id: 'P', name: 'P', kind: 'p', produces: [{ id: 'pb', messageTypeId: 'mt1', channelId: 'q', ratePerSec: 30 }], consumes: [] }],
    });
    const e = new Engine(m);
    run(e, 4);
    expect(kinds(e).has('rejects')).toBe(true);
  });
});
