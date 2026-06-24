import type { BusModel, Channel, Position } from '../engine/model';
import { CURRENT_MODEL_VERSION } from '../engine/model';

/**
 * Default scenario — a credit-union Service Bus backbone (real Azure topology)
 * covering three representative use cases:
 *  1. New customer/account on core banking → topic fans out to subscriptions for
 *     CRM, card issuance, and the data lake.
 *  2. CRM reacts to the new customer by emitting customer.updated (non-contact
 *     flag) onto the crm-events topic → email + custom DB subscriptions.
 *  3. Every API invocation → api-audit topic → SIEM + data-lake subscriptions.
 *
 * Topics route to Subscriptions by filter; each subscription has its own
 * intrinsic dead-letter sub-queue (maxDeliveryCount). Consumers read
 * subscriptions, never topics directly.
 */
const topic = (id: string, name: string, position: Position): Channel => ({
  id, name, resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0, position,
});
const sub = (id: string, name: string, parentId: string, position: Position, filter: Channel['filter'] = { kind: 'all' }): Channel => ({
  id, name, resourceType: 'sb-subscription', parentId, filter,
  capacity: 0, maxDeliveryCount: 5, position,
});

export function northwindScenario(): BusModel {
  return {
    version: CURRENT_MODEL_VERSION,
    name: 'Northwind event backbone',
    seed: 1,
    messageTypes: [
      { id: 'mt-cust-created', entity: 'customer', action: 'created', intent: 'event', attributes: { customerId: 'string', name: 'string', branch: 'string' } },
      { id: 'mt-acct-created', entity: 'account', action: 'created', intent: 'event', attributes: { accountId: 'string', customerId: 'string', product: 'string' } },
      { id: 'mt-cust-updated', entity: 'customer', action: 'updated', intent: 'event', attributes: { customerId: 'string', field: 'string', value: 'string' } },
      { id: 'mt-api-invoked', entity: 'api', action: 'invoked', intent: 'event', attributes: { caller: 'string', route: 'string', customerId: 'string', accountId: 'string' } },
    ],
    channels: [
      topic('core-events', 'core-events', { x: 320, y: 80 }),
      // CRM is the relationship hub — it wants new customers (its reaction keys on them)
      sub('sub-core-crm', 'to-crm', 'core-events', { x: 600, y: 40 }, { kind: 'correlation', subject: 'customer.created' }),
      // Card Issuance only wants NEW CHECKING ACCOUNTS (those get a debit card) —
      // it never sees customer updates, savings, or CDs. Real content filtering.
      sub('sub-core-card', 'to-cards', 'core-events', { x: 600, y: 170 }, { kind: 'correlation', subject: 'account.created', properties: { product: 'checking' } }),
      // the Data Lake legitimately ingests EVERYTHING (analytics) — "all" is correct here
      sub('sub-core-lake', 'core→lake', 'core-events', { x: 600, y: 300 }),

      topic('crm-events', 'crm-events', { x: 1120, y: 120 }),
      sub('sub-crm-email', 'to-email', 'crm-events', { x: 1380, y: 60 }),
      sub('sub-crm-db', 'to-customdb', 'crm-events', { x: 1380, y: 200 }),

      topic('api-audit', 'api-audit', { x: 320, y: 620 }),
      sub('sub-audit-siem', 'to-siem', 'api-audit', { x: 600, y: 560 }),
      sub('sub-audit-lake', 'audit→lake', 'api-audit', { x: 600, y: 690 }),
    ],
    buses: [],
    systems: [
      {
        id: 'sys-core', name: 'Core Banking', kind: 'core-banking', position: { x: 40, y: 60 },
        produces: [
          { id: 'pb-core-cust', messageTypeId: 'mt-cust-created', channelId: 'core-events', ratePerSec: 0.5, payload: { customerId: { kind: 'sequence', prefix: 'CUST-' }, name: { kind: 'static', value: 'New Member' }, branch: { kind: 'static', value: 'Central' } } },
          { id: 'pb-core-acct', messageTypeId: 'mt-acct-created', channelId: 'core-events', ratePerSec: 0.7, payload: { accountId: { kind: 'sequence', prefix: 'ACCT-' }, customerId: { kind: 'sequence', prefix: 'CUST-' }, product: { kind: 'choice', choices: [{ value: 'checking', weight: 45 }, { value: 'savings', weight: 35 }, { value: 'cd', weight: 20 }] } } },
        ],
        consumes: [],
      },
      {
        id: 'sys-api', name: 'API Gateway', kind: 'gateway', position: { x: 40, y: 640 },
        produces: [{ id: 'pb-api', messageTypeId: 'mt-api-invoked', channelId: 'api-audit', ratePerSec: 8, payload: { caller: { kind: 'static', value: 'mobile-app' }, route: { kind: 'static', value: 'GET /accounts/{id}' }, customerId: { kind: 'sequence', prefix: 'CUST-' }, accountId: { kind: 'sequence', prefix: 'ACCT-' } } }],
        consumes: [],
      },
      {
        id: 'sys-crm', name: 'CRM', kind: 'crm', position: { x: 860, y: 40 },
        produces: [],
        consumes: [{ id: 'cb-crm-core', channelId: 'sub-core-crm', ratePerSec: 2, failureRate: 0.02 }],
        reactions: [{ id: 'rx-crm-noncontact', whenChannelId: 'sub-core-crm', whenMessageTypeId: 'mt-cust-created', emitMessageTypeId: 'mt-cust-updated', emitChannelId: 'crm-events', payload: { customerId: { kind: 'copy', from: 'customerId' }, field: { kind: 'static', value: 'non_contact' }, value: { kind: 'static', value: 'true' } } }],
      },
      { id: 'sys-card', name: 'Card Issuance', kind: 'cards', position: { x: 860, y: 180 }, produces: [], consumes: [{ id: 'cb-card', channelId: 'sub-core-card', ratePerSec: 2, failureRate: 0.05 }] },
      { id: 'sys-lake', name: 'Data Lake (Databricks)', kind: 'analytics', position: { x: 860, y: 400 }, produces: [], consumes: [{ id: 'cb-lake-core', channelId: 'sub-core-lake', ratePerSec: 3, failureRate: 0 }, { id: 'cb-lake-audit', channelId: 'sub-audit-lake', ratePerSec: 12, failureRate: 0 }] },
      { id: 'sys-email', name: 'Email Server', kind: 'messaging', position: { x: 1640, y: 60 }, produces: [], consumes: [{ id: 'cb-email', channelId: 'sub-crm-email', ratePerSec: 1, failureRate: 0.03 }] },
      { id: 'sys-customdb', name: 'Custom DB', kind: 'database', position: { x: 1640, y: 200 }, produces: [], consumes: [{ id: 'cb-customdb', channelId: 'sub-crm-db', ratePerSec: 1, failureRate: 0 }] },
      { id: 'sys-siem', name: 'SIEM / Audit', kind: 'security', position: { x: 860, y: 560 }, produces: [], consumes: [{ id: 'cb-siem', channelId: 'sub-audit-siem', ratePerSec: 10, failureRate: 0 }] },
    ],
  };
}
