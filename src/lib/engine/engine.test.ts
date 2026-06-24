import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, System, Channel } from './model';
import { CURRENT_MODEL_VERSION } from './model';

// ---- builders -------------------------------------------------------------

function channel(id: string, resourceType: Channel['resourceType'], extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function sub(id: string, parentId: string, extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType: 'sb-subscription', parentId, filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'test', seed: 1,
    messageTypes: [{ id: 'mt1', entity: 'account', action: 'created', intent: 'event', attributes: {} }],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function producer(name: string, channelId: string, ratePerSec: number): System {
  return { id: name, name, kind: 'producer', produces: [{ id: `${name}-p`, messageTypeId: 'mt1', channelId, ratePerSec }], consumes: [] };
}
function consumer(name: string, channelId: string, ratePerSec: number, failureRate = 0): System {
  return { id: name, name, kind: 'consumer', produces: [], consumes: [{ id: `${name}-c`, channelId, ratePerSec, failureRate }] };
}
function run(engine: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) engine.tick(step);
}

// ---------------------------------------------------------------------------

describe('Engine — production', () => {
  it('emits at the configured rate into a queue', () => {
    const e = new Engine(model({ channels: [channel('q1', 'sb-queue')], systems: [producer('P', 'q1', 2)] }));
    run(e, 5);
    expect(e.totals().born).toBeGreaterThanOrEqual(9);
    expect(e.totals().born).toBeLessThanOrEqual(11);
    expect(e.channelDepth('q1')).toBe(e.totals().born);
  });

  it('is deterministic across identical runs', () => {
    const build = () => new Engine(model({ channels: [channel('q1', 'sb-queue')], systems: [producer('P', 'q1', 3), consumer('C', 'q1', 1, 0.2)] }));
    const a = build(); const b = build();
    run(a, 10); run(b, 10);
    expect(a.totals()).toEqual(b.totals());
  });
});

describe('Engine — consumption & backlog', () => {
  it('keeps a queue near-empty when consumer outpaces producer', () => {
    const e = new Engine(model({ channels: [channel('q1', 'sb-queue')], systems: [producer('P', 'q1', 2), consumer('C', 'q1', 10)] }));
    run(e, 10);
    expect(e.channelDepth('q1')).toBeLessThanOrEqual(1);
    expect(e.totals().consumed).toBeGreaterThan(15);
  });

  it('grows a backlog when producer outpaces consumer', () => {
    const e = new Engine(model({ channels: [channel('q1', 'sb-queue')], systems: [producer('P', 'q1', 10), consumer('C', 'q1', 2)] }));
    run(e, 10);
    expect(e.channelDepth('q1')).toBeGreaterThan(60);
  });
});

describe('Engine — topic → subscriptions', () => {
  it('routes one copy to every subscription', () => {
    const m = model({
      channels: [channel('t1', 'sb-topic'), sub('sA', 't1'), sub('sB', 't1')],
      systems: [producer('P', 't1', 1), consumer('A', 'sA', 0), consumer('B', 'sB', 0)],
    });
    const e = new Engine(m);
    run(e, 5);
    const published = e.systemStats('P').published;
    expect(e.totals().born).toBe(published * 2);
    expect(e.channelDepth('sA')).toBe(published);
    expect(e.channelDepth('sB')).toBe(published);
  });

  it('a correlation filter only accepts matching messages', () => {
    const m = model({
      messageTypes: [
        { id: 'acct', entity: 'account', action: 'created', intent: 'event', attributes: {} },
        { id: 'cust', entity: 'customer', action: 'created', intent: 'event', attributes: {} },
      ],
      channels: [
        channel('t1', 'sb-topic'),
        sub('accts', 't1', { filter: { kind: 'correlation', subject: 'account.created' } }),
        sub('all', 't1', { filter: { kind: 'all' } }),
      ],
      systems: [
        { id: 'P', name: 'P', kind: 'p', produces: [
          { id: 'pa', messageTypeId: 'acct', channelId: 't1', ratePerSec: 2 },
          { id: 'pc', messageTypeId: 'cust', channelId: 't1', ratePerSec: 2 },
        ], consumes: [] },
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    // "all" gets both types; "accts" only account.created
    expect(e.channelDepth('all')).toBeGreaterThan(e.channelDepth('accts'));
    expect(e.channelDepth('accts')).toBeGreaterThan(0);
  });
});

describe('Engine — competing consumers', () => {
  it('delivers each queued message to exactly one consumer (no dups)', () => {
    const m = model({ channels: [channel('q1', 'sb-queue')], systems: [producer('P', 'q1', 10), consumer('A', 'q1', 100), consumer('B', 'q1', 100)] });
    const e = new Engine(m);
    run(e, 10);
    const t = e.totals();
    expect(t.consumed).toBe(t.born);
    const a = e.systemStats('A').consumed; const b = e.systemStats('B').consumed;
    expect(a + b).toBe(t.consumed);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
  });
});

describe('Engine — intrinsic dead-letter', () => {
  it('dead-letters messages that exhaust retries to the entity DLQ', () => {
    const m = model({ channels: [channel('q1', 'sb-queue', { maxDeliveryCount: 3 })], systems: [producer('P', 'q1', 5), consumer('C', 'q1', 50, 1.0)] });
    const e = new Engine(m);
    run(e, 5);
    const t = e.totals();
    expect(t.deadLettered).toBeGreaterThan(0);
    expect(e.channelDlqDepth('q1')).toBe(t.deadLettered);
    expect(t.consumed).toBe(0);
  });

  it('a fromDlq consumer can drain the dead-letter sub-queue', () => {
    const m = model({
      channels: [channel('q1', 'sb-queue', { maxDeliveryCount: 2 })],
      systems: [
        producer('P', 'q1', 5),
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cc', channelId: 'q1', ratePerSec: 50, failureRate: 1.0 }] },
        { id: 'R', name: 'Replay', kind: 'r', produces: [], consumes: [{ id: 'rc', channelId: 'q1', ratePerSec: 50, failureRate: 0, fromDlq: true }] },
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    expect(e.systemStats('R').consumed).toBeGreaterThan(0); // drained the DLQ
  });

  it('maxDeliveryCount 0 retries forever (no dead-lettering)', () => {
    const m = model({ channels: [channel('q1', 'sb-queue', { maxDeliveryCount: 0 })], systems: [producer('P', 'q1', 5), consumer('C', 'q1', 50, 1.0)] });
    const e = new Engine(m);
    run(e, 5);
    expect(e.totals().deadLettered).toBe(0);
    expect(e.channelDepth('q1')).toBeGreaterThan(0); // piling up, retried forever
  });
});

describe('Engine — conservation invariant', () => {
  it('never creates or loses messages across a mixed topology', () => {
    const m = model({
      channels: [
        channel('q1', 'sb-queue', { maxDeliveryCount: 2 }),
        channel('t1', 'sb-topic'), sub('s1', 't1'), sub('s2', 't1'),
      ],
      systems: [
        producer('P1', 'q1', 7), producer('P2', 't1', 4),
        consumer('C1', 'q1', 3, 0.3), consumer('C2', 's1', 5), consumer('C3', 's2', 2),
        { id: 'D', name: 'D', kind: 'd', produces: [], consumes: [{ id: 'dc', channelId: 'q1', ratePerSec: 1, failureRate: 0, fromDlq: true }] },
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 400; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
    expect(e.totals().born).toBeGreaterThan(0);
  });
});

describe('Engine — reset', () => {
  it('returns to a clean zeroed state', () => {
    const e = new Engine(model({ channels: [channel('q1', 'sb-queue')], systems: [producer('P', 'q1', 5), consumer('C', 'q1', 1)] }));
    run(e, 5);
    expect(e.totals().born).toBeGreaterThan(0);
    e.reset();
    expect(e.time).toBe(0);
    expect(e.totals().born).toBe(0);
    expect(e.channelDepth('q1')).toBe(0);
  });
});
