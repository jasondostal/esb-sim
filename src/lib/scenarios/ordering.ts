import type { BusModel } from '../engine/model';
import { CURRENT_MODEL_VERSION } from '../engine/model';

/**
 * Ordering-hazard scenario — two systems update the SAME customers' prefs.
 *
 * Web App and Branch App both emit customer.updated for CUST-7 and CUST-9
 * (one changes the address, the other the non-contact flag). They land on a
 * shared queue drained by two competing CRM writers with occasional retries —
 * so updates for the same customer can be applied OUT OF ORDER (the stale write
 * wins → lost update). The queue declares orderingKey=customerId; flip its
 * `session` toggle on to pin each customer to one writer with head-of-line
 * retry, and the out-of-order alerts clear (the cost is head-of-line blocking).
 */
export function orderingScenario(): BusModel {
  const upd = (id: string, channelId: string, customer: string, field: string, rate: number) => ({
    id, messageTypeId: 'cust-updated', channelId, ratePerSec: rate,
    payload: {
      customerId: { kind: 'static' as const, value: customer },
      field: { kind: 'static' as const, value: field },
    },
  });
  return {
    version: CURRENT_MODEL_VERSION,
    name: 'Ordering hazard',
    seed: 1,
    messageTypes: [
      {
        id: 'cust-updated', entity: 'customer', action: 'updated', intent: 'event',
        attributes: { customerId: 'string', field: 'string', value: 'string' },
      },
    ],
    channels: [
      // a shared queue ordered by customerId; sessions OFF so the hazard shows
      { id: 'crm-q', name: 'crm-writes', resourceType: 'sb-queue', capacity: 0, maxDeliveryCount: 0, orderingKey: 'customerId', session: false, position: { x: 430, y: 230 } },
    ],
    buses: [],
    systems: [
      {
        id: 'web', name: 'Web App', kind: 'channel-app', position: { x: 60, y: 90 },
        produces: [upd('web-7', 'crm-q', 'CUST-7', 'address', 2), upd('web-9', 'crm-q', 'CUST-9', 'address', 2)],
        consumes: [],
      },
      {
        id: 'branch', name: 'Branch App', kind: 'channel-app', position: { x: 60, y: 360 },
        produces: [upd('br-7', 'crm-q', 'CUST-7', 'non_contact', 2), upd('br-9', 'crm-q', 'CUST-9', 'non_contact', 2)],
        consumes: [],
      },
      {
        id: 'w1', name: 'CRM Writer 1', kind: 'crm', position: { x: 800, y: 110 },
        produces: [], consumes: [{ id: 'w1c', channelId: 'crm-q', ratePerSec: 8, failureRate: 0.25 }],
      },
      {
        id: 'w2', name: 'CRM Writer 2', kind: 'crm', position: { x: 800, y: 360 },
        produces: [], consumes: [{ id: 'w2c', channelId: 'crm-q', ratePerSec: 8, failureRate: 0.25 }],
      },
    ],
  };
}
