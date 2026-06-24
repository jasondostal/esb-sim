import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import { azureAllScenario } from '../scenarios/azure-all';

/**
 * The headline end-to-end flow of the "all services" showcase:
 *   API Gateway --open-account (command)--> acct-requests (queue)
 *     -> Core Banking consumes & REACTS --acct-created (event)--> core-events (topic)
 *       -> to-crm   -> CRM reacts --cust-updated--> crm-events -> to-email -> Email
 *       -> to-audit -> Audit Log
 *       -> to-lake  -> Databricks (data lake)
 * Firing one open-account off the gateway should drive the entire cascade,
 * carrying a single correlationId from the API call to the lake.
 */
describe('open-account end-to-end chain', () => {
  it('an API call creates an account that is audited and landed in the lake', () => {
    const e = new Engine(azureAllScenario());
    e.producersPaused = true; // only the fired command flows (as fire-one does)
    const fired = e.fireEvent(
      'acct-requests',
      'open-account',
      { customerId: 'CUST-9', product: 'checking' },
      undefined,
      undefined,
      { systemId: 'apigw', bindingId: 'p-open' },
    );

    const transits: Record<string, any>[] = [];
    for (let i = 0; i < 60; i++) {
      e.tick(0.05);
      transits.push(...e.drainTransits());
      const t = e.totals();
      expect(t.born).toBe(t.consumed + t.discarded + t.inFlight);
    }

    // first hop animates the real publish edge (gateway → queue), not a bare inject
    const first = transits[0];
    expect(first.kind).toBe('produce');
    expect(first.edgeId).toBe('e:prod:p-open');
    expect(first.fromNodeId).toBe('apigw');

    // the command opened an account
    expect(e.systemStats('dna').consumed).toBe(1);
    // ...which was audited and recorded to the lake, and triggered the welcome mail
    expect(e.systemStats('audit').consumed).toBe(1);
    expect(e.systemStats('email').consumed).toBe(1);
    const toLake = transits.find((t) => t.toNodeId === 'databricks' && t.typeId === 'acct-created');
    expect(toLake).toBeTruthy();
    expect(toLake!.payload.customerId).toBe('CUST-9');

    // the whole cascade shares the fired command's correlationId
    const corr = new Set(transits.map((t) => t.correlationId));
    expect(corr.size).toBe(1);
    expect([...corr][0]).toBe(fired.correlationId);
  });
});
