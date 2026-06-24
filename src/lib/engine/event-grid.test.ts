import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import type { BusModel, Channel } from './model';
import { CURRENT_MODEL_VERSION } from './model';

function channel(id: string, resourceType: Channel['resourceType'], extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function egSub(id: string, parentId: string, endpoint: string, extra: Partial<Channel> = {}): Channel {
  return { id, name: id, resourceType: 'eg-subscription', parentId, endpoint, filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 0, ...extra };
}
function model(parts: Partial<BusModel>): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'eg', seed: 1,
    messageTypes: [
      { id: 'acct', entity: 'account', action: 'created', intent: 'event', attributes: {} },
      { id: 'cust', entity: 'customer', action: 'created', intent: 'event', attributes: {} },
    ],
    channels: [], buses: [], systems: [], ...parts,
  };
}
function producer(id: string, typeId: string, channelId: string, rate: number) {
  return { id, messageTypeId: typeId, channelId, ratePerSec: rate };
}
function run(e: Engine, seconds: number, step = 0.05) {
  for (let i = 0; i < Math.round(seconds / step); i++) e.tick(step);
}
const conserves = (e: Engine) => { const t = e.totals(); return t.born === t.consumed + t.discarded + t.inFlight; };

describe('Event Grid — push delivery', () => {
  it('pushes events to a system endpoint (no polling consumer)', () => {
    const m = model({
      channels: [channel('egt', 'eg-topic'), egSub('es', 'egt', 'Handler')],
      systems: [
        { id: 'Src', name: 'Src', kind: 'src', produces: [producer('p', 'acct', 'egt', 5)], consumes: [] },
        { id: 'Handler', name: 'Handler', kind: 'fn', produces: [], consumes: [] }, // no ConsumerBinding — pushed
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 100; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
    expect(e.systemStats('Handler').consumed).toBeGreaterThan(0);
  });

  it('routes to event subscriptions by filter', () => {
    const m = model({
      channels: [
        channel('egt', 'eg-topic'),
        egSub('es-acct', 'egt', 'A', { filter: { kind: 'correlation', subject: 'account.created' } }),
        egSub('es-all', 'egt', 'B'),
      ],
      systems: [
        { id: 'Src', name: 'Src', kind: 'src', produces: [producer('pa', 'acct', 'egt', 3), producer('pc', 'cust', 'egt', 3)], consumes: [] },
        { id: 'A', name: 'A', kind: 'fn', produces: [], consumes: [] },
        { id: 'B', name: 'B', kind: 'fn', produces: [], consumes: [] },
      ],
    });
    const e = new Engine(m);
    run(e, 5);
    // A only gets account.created; B gets both
    expect(e.systemStats('B').consumed).toBeGreaterThan(e.systemStats('A').consumed);
    expect(e.systemStats('A').consumed).toBeGreaterThan(0);
  });

  it('retries then dead-letters to a blob when the endpoint keeps failing', () => {
    const m = model({
      channels: [
        channel('egt', 'eg-topic'),
        egSub('es', 'egt', 'Handler', { pushFailureRate: 1, maxDeliveryCount: 3, deadLetterTo: 'blob' }),
        channel('blob', 'storage-queue'),
      ],
      systems: [
        { id: 'Src', name: 'Src', kind: 'src', produces: [producer('p', 'acct', 'egt', 5)], consumes: [] },
        { id: 'Handler', name: 'Handler', kind: 'fn', produces: [], consumes: [] },
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 100; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
    expect(e.systemStats('Handler').consumed).toBe(0);
    expect(e.channelDepth('blob')).toBeGreaterThan(0); // dead-lettered to the blob
  });

  it('holds events while the endpoint is down, delivers on recovery', () => {
    const handler: any = { id: 'Handler', name: 'Handler', kind: 'fn', produces: [], consumes: [], down: true };
    const m = model({
      channels: [channel('egt', 'eg-topic'), egSub('es', 'egt', 'Handler')],
      systems: [{ id: 'Src', name: 'Src', kind: 'src', produces: [producer('p', 'acct', 'egt', 5)], consumes: [] }, handler],
    });
    const e = new Engine(m);
    run(e, 2);
    expect(e.systemStats('Handler').consumed).toBe(0);
    expect(e.channelDepth('es')).toBeGreaterThan(0); // backed up
    handler.down = false;
    run(e, 2);
    expect(e.systemStats('Handler').consumed).toBeGreaterThan(0);
  });

  it('can push to a resource endpoint (EG → Service Bus queue)', () => {
    const m = model({
      channels: [channel('egt', 'eg-topic'), egSub('es', 'egt', 'q'), channel('q', 'sb-queue')],
      systems: [
        { id: 'Src', name: 'Src', kind: 'src', produces: [producer('p', 'acct', 'egt', 5)], consumes: [] },
        { id: 'C', name: 'C', kind: 'c', produces: [], consumes: [{ id: 'cb', channelId: 'q', ratePerSec: 50, failureRate: 0 }] },
      ],
    });
    const e = new Engine(m);
    for (let i = 0; i < 100; i++) { e.tick(0.05); expect(conserves(e)).toBe(true); }
    expect(e.systemStats('C').consumed).toBeGreaterThan(0); // arrived on the SB queue and was consumed
  });
});
