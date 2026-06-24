import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import { CURRENT_MODEL_VERSION, type BusModel } from './model';

/**
 * A causal-cascade model (Service Bus topology):
 *   Core --account.created--> core (topic) -> core-sub
 *   CRM consumes core-sub, REACTS: emits customer.updated --> crm (topic)
 *   crm -> crm-email, crm-db ; Email + DB consume those subscriptions.
 * Fire one account.created carrying a customerId; it cascades, carrying the
 * SAME customerId all the way to Email/DB.
 */
function cascadeModel(): BusModel {
  return {
    version: CURRENT_MODEL_VERSION, name: 'cascade', seed: 1,
    messageTypes: [
      { id: 'acct-created', entity: 'account', action: 'created', intent: 'event', attributes: { accountId: 'string', customerId: 'string' } },
      { id: 'cust-updated', entity: 'customer', action: 'updated', intent: 'event', attributes: { customerId: 'string', field: 'string' } },
    ],
    channels: [
      { id: 'core', name: 'core', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0 },
      { id: 'core-sub', name: 'core-sub', resourceType: 'sb-subscription', parentId: 'core', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 0 },
      { id: 'crm', name: 'crm', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0 },
      { id: 'crm-email', name: 'crm-email', resourceType: 'sb-subscription', parentId: 'crm', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 0 },
      { id: 'crm-db', name: 'crm-db', resourceType: 'sb-subscription', parentId: 'crm', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 0 },
    ],
    buses: [],
    systems: [
      {
        id: 'CRM', name: 'CRM', kind: 'crm',
        produces: [],
        consumes: [{ id: 'crm-in', channelId: 'core-sub', ratePerSec: 100, failureRate: 0 }],
        reactions: [{
          id: 'r1', whenChannelId: 'core-sub', whenMessageTypeId: 'acct-created',
          emitMessageTypeId: 'cust-updated', emitChannelId: 'crm',
          payload: { customerId: { kind: 'copy', from: 'customerId' }, field: { kind: 'static', value: 'lastAccount' } },
        }],
      },
      { id: 'Email', name: 'Email', kind: 'mail', produces: [], consumes: [{ id: 'email-in', channelId: 'crm-email', ratePerSec: 100, failureRate: 0 }] },
      { id: 'DB', name: 'CustomDB', kind: 'db', produces: [], consumes: [{ id: 'db-in', channelId: 'crm-db', ratePerSec: 100, failureRate: 0 }] },
    ],
  };
}

describe('reactions / cascade', () => {
  it('a fired event cascades and conserves messages', () => {
    const e = new Engine(cascadeModel());
    const fired = e.fireEvent('core', 'acct-created', { accountId: 'A-7', customerId: 'C-42' });
    for (let i = 0; i < 40; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
    expect(fired.correlationId).toBe(fired.id);
    expect(e.systemStats('CRM').consumed).toBe(1);
    expect(e.systemStats('Email').consumed).toBe(1);
    expect(e.systemStats('DB').consumed).toBe(1);
  });

  it('carries payload values along the causal chain (copy)', () => {
    const e = new Engine(cascadeModel());
    e.fireEvent('core', 'acct-created', { accountId: 'A-7', customerId: 'C-42' });
    const transits: Record<string, any>[] = [];
    for (let i = 0; i < 40; i++) { e.tick(0.05); transits.push(...e.drainTransits()); }
    const toEmail = transits.find((t) => t.toNodeId === 'Email');
    expect(toEmail).toBeTruthy();
    expect(toEmail!.typeId).toBe('cust-updated');
    expect(toEmail!.payload.customerId).toBe('C-42');
    expect(toEmail!.payload.field).toBe('lastAccount');
  });

  it('shares one correlationId across the whole fired chain', () => {
    const e = new Engine(cascadeModel());
    const fired = e.fireEvent('core', 'acct-created', { customerId: 'C-1', accountId: 'A-1' });
    const all: Record<string, any>[] = [];
    for (let i = 0; i < 40; i++) { e.tick(0.05); all.push(...e.drainTransits()); }
    const corr = new Set(all.map((t) => t.correlationId));
    expect(corr.size).toBe(1);
    expect([...corr][0]).toBe(fired.correlationId);
    const react = all.find((t) => t.kind === 'react');
    expect(react).toBeTruthy();
    expect(react!.causationId).toBe(fired.id);
  });

  it('reactions add load to a continuously-running model without losing messages', () => {
    const m = cascadeModel();
    m.systems.push({ id: 'Core', name: 'Core', kind: 'core', produces: [{ id: 'core-out', messageTypeId: 'acct-created', channelId: 'core', ratePerSec: 5 }], consumes: [] });
    const e = new Engine(m);
    for (let i = 0; i < 200; i++) {
      e.tick(0.05);
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }
    expect(e.systemStats('Email').consumed).toBeGreaterThan(0);
  });
});
