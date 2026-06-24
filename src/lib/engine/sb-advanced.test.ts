import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, Channel, ProducerBinding } from './model';
import { CURRENT_MODEL_VERSION } from './model';

function channel(id: string, resourceType: Channel['resourceType'], extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'sb-adv', seed: 1,
    messageTypes: [{ id: 'mt', entity: 'account', action: 'created', intent: 'event', attributes: { k: 'string' } }],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function producer(id: string, channelId: string, rate: number, payload?: ProducerBinding['payload']): ProducerBinding {
  return { id, messageTypeId: 'mt', channelId, ratePerSec: rate, payload };
}
function run(e: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) e.tick(step);
}
const conserves = (e: Engine) => { const t = e.totals(); return t.born === t.consumed + t.discarded + t.inFlight; };

describe('SB advanced — TTL', () => {
  it('dead-letters messages older than the TTL', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { ttlSeconds: 2 })],
      systems: [{ id: 'P', name: 'P', kind: 'p', produces: [producer('pb', 'q', 10)], consumes: [] }], // no consumer
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.channelDlqDepth('q')).toBeGreaterThan(0);
    expect(e.totals().deadLettered).toBeGreaterThan(0);
    for (let i = 0; i < 60; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
  });
});

describe('SB advanced — peek-lock duplicates', () => {
  it('redelivers duplicates that the consumer then detects (at-least-once)', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { lockExpiryRate: 1 })], // every delivery redelivers once
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [producer('pb', 'q', 5)], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 100, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 120; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
    expect(e.totals().duplicates).toBeGreaterThan(0);
    expect(e.alerts().some((a) => a.kind === 'duplicate' && a.nodeId === 'C')).toBe(true);
  });

  it('no peek-lock => no duplicates', () => {
    const m = model({
      channels: [channel('q', 'sb-queue')],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [producer('pb', 'q', 5)], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 100, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.totals().duplicates).toBe(0);
  });
});

describe('SB advanced — duplicate detection (dedup)', () => {
  it('drops re-sent messages sharing a dedup key within the window', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { dedupWindowSeconds: 5, dedupKey: 'k' })],
      systems: [{ id: 'P', name: 'P', kind: 'p', produces: [producer('pb', 'q', 10, { k: { kind: 'static', value: 'SAME' } })], consumes: [] }],
    });
    const e = new Engine(m);
    run(e, 6);
    expect(e.totals().deduped).toBeGreaterThan(0);
    expect(e.totals().born).toBeLessThan(e.totals().published); // most were duplicates, dropped
  });

  it('distinct dedup keys are not dropped', () => {
    const m = model({
      channels: [channel('q', 'sb-queue', { dedupWindowSeconds: 5, dedupKey: 'k' })],
      systems: [{ id: 'P', name: 'P', kind: 'p', produces: [producer('pb', 'q', 10, { k: { kind: 'sequence', prefix: 'K-' } })], consumes: [] }],
    });
    const e = new Engine(m);
    run(e, 4);
    expect(e.totals().deduped).toBe(0);
  });
});

describe('SB advanced — auto-forward', () => {
  it('forwards messages to the target entity (a move)', () => {
    const m = model({
      channels: [channel('a', 'sb-queue', { autoForwardTo: 'b' }), channel('b', 'sb-queue')],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [producer('pb', 'a', 5)], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'b', ratePerSec: 50, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 120; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
    expect(e.systemStats('C').consumed).toBeGreaterThan(0);
    expect(e.channelDepth('a')).toBe(0); // 'a' just forwards, never holds
  });
});
