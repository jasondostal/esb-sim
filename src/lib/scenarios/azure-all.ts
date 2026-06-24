import type { BusModel } from '../engine/model';
import { CURRENT_MODEL_VERSION } from '../engine/model';

/**
 * Showcase: a Northwind member platform spanning ALL the Azure messaging services.
 *  - Open-account chain (the headline E2E flow): API Gateway sends an
 *    `open-account` COMMAND onto the acct-requests queue → Core Banking
 *    consumes it and reacts by emitting an `acct-created` EVENT onto the
 *    core-events topic → which fans out to three subscriptions: CRM (welcome →
 *    Email), Audit Log, and Databricks (the data lake). Fire one off the
 *    gateway's open-account producer to watch the whole cascade.
 *  - Event Grid eg-audit ← API Gateway; pushes api.invoked to SIEM (Function).
 *  - Event Hub telemetry ← Core Banking; consumer group → Databricks.
 *  - Storage queue batch-files ← File Drop → Batch Processor.
 *  - APIM member-api (synchronous reads) → backend Core Banking.
 */
export function azureAllScenario(): BusModel {
  return {
    version: CURRENT_MODEL_VERSION,
    name: 'Northwind on Azure (all services)',
    seed: 1,
    messageTypes: [
      { id: 'open-account', entity: 'account', action: 'open-requested', intent: 'command', attributes: { customerId: 'string', product: 'string' } },
      { id: 'acct-created', entity: 'account', action: 'created', intent: 'event', attributes: { accountId: 'string', customerId: 'string' } },
      { id: 'cust-updated', entity: 'customer', action: 'updated', intent: 'event', attributes: { customerId: 'string', field: 'string' } },
      { id: 'api-invoked', entity: 'api', action: 'invoked', intent: 'event', attributes: { caller: 'string', route: 'string', customerId: 'string' } },
      { id: 'metric', entity: 'telemetry', action: 'recorded', intent: 'event', attributes: { metric: 'string', value: 'number' } },
      { id: 'file', entity: 'file', action: 'received', intent: 'command', attributes: { fileId: 'string' } },
    ],
    channels: [
      // Service Bus — open-account command queue (gateway → core)
      { id: 'acct-requests', name: 'acct-requests', resourceType: 'sb-queue', capacity: 0, maxDeliveryCount: 5, position: { x: 60, y: 190 } },
      // Service Bus — core-events topic and its three subscriptions
      { id: 'core-events', name: 'core-events', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0, position: { x: 360, y: 60 } },
      { id: 'sub-crm', name: 'to-crm', resourceType: 'sb-subscription', parentId: 'core-events', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 5, position: { x: 620, y: 60 } },
      { id: 'sub-audit', name: 'to-audit', resourceType: 'sb-subscription', parentId: 'core-events', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 5, position: { x: 620, y: 175 } },
      { id: 'sub-lake', name: 'to-lake', resourceType: 'sb-subscription', parentId: 'core-events', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 5, position: { x: 760, y: 460 } },
      { id: 'crm-events', name: 'crm-events', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0, position: { x: 1120, y: 60 } },
      { id: 'sub-email', name: 'to-email', resourceType: 'sb-subscription', parentId: 'crm-events', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 5, position: { x: 1360, y: 60 } },
      // Event Grid
      { id: 'eg-audit', name: 'eg-audit', resourceType: 'eg-topic', capacity: 0, maxDeliveryCount: 0, position: { x: 360, y: 320 } },
      { id: 'es-siem', name: 'to-siem', resourceType: 'eg-subscription', parentId: 'eg-audit', filter: { kind: 'all' }, endpoint: 'siem', pushFailureRate: 0.02, maxDeliveryCount: 5, deadLetterTo: 'eg-dl', capacity: 0, position: { x: 620, y: 320 } },
      { id: 'eg-dl', name: 'eg-deadletter', resourceType: 'storage-queue', capacity: 0, maxDeliveryCount: 0, position: { x: 620, y: 440 } },
      // Event Hub
      { id: 'telemetry', name: 'telemetry', resourceType: 'event-hub', partitionCount: 4, capacity: 0, maxDeliveryCount: 0, position: { x: 360, y: 560 } },
      { id: 'cg-lake', name: 'databricks', resourceType: 'event-hub-consumer-group', parentId: 'telemetry', capacity: 0, maxDeliveryCount: 0, position: { x: 620, y: 560 } },
      // Storage queue
      { id: 'batch-files', name: 'batch-files', resourceType: 'storage-queue', capacity: 0, maxDeliveryCount: 5, ttlSeconds: 60, position: { x: 360, y: 700 } },
      // APIM (sync read-side)
      { id: 'member-api', name: 'member-api', resourceType: 'apim', backend: 'dna', requestRate: 12, backendErrorRate: 0.01, capacity: 0, maxDeliveryCount: 0, position: { x: 360, y: 180 } },
    ],
    buses: [],
    systems: [
      { id: 'dna', name: 'Core Banking', kind: 'core-banking', position: { x: 60, y: 60 },
        produces: [
          { id: 'p-metric', messageTypeId: 'metric', channelId: 'telemetry', ratePerSec: 6 },
        ],
        consumes: [{ id: 'c-acctreq', channelId: 'acct-requests', ratePerSec: 4, failureRate: 0 }],
        // an open-account command opens the account → publishes the acct-created event
        reactions: [{ id: 'rx-open', whenChannelId: 'acct-requests', whenMessageTypeId: 'open-account', emitMessageTypeId: 'acct-created', emitChannelId: 'core-events', payload: { accountId: { kind: 'sequence', prefix: 'ACCT-' }, customerId: { kind: 'copy', from: 'customerId' } } }] },
      { id: 'apigw', name: 'API Gateway', kind: 'gateway', position: { x: 60, y: 320 },
        produces: [
          { id: 'p-open', messageTypeId: 'open-account', channelId: 'acct-requests', ratePerSec: 0.5, payload: { customerId: { kind: 'sequence', prefix: 'CUST-' }, product: { kind: 'static', value: 'checking' } } },
          { id: 'p-api', messageTypeId: 'api-invoked', channelId: 'eg-audit', ratePerSec: 8, payload: { caller: { kind: 'static', value: 'mobile' }, route: { kind: 'static', value: 'GET /accounts' }, customerId: { kind: 'sequence', prefix: 'CUST-' } } },
        ], consumes: [] },
      { id: 'filedrop', name: 'File Drop', kind: 'sftp', position: { x: 60, y: 700 },
        produces: [{ id: 'p-file', messageTypeId: 'file', channelId: 'batch-files', ratePerSec: 0.5, payload: { fileId: { kind: 'sequence', prefix: 'FILE-' } } }], consumes: [] },
      { id: 'crm', name: 'CRM', kind: 'function', position: { x: 860, y: 60 },
        produces: [], consumes: [{ id: 'c-crm', channelId: 'sub-crm', ratePerSec: 2, failureRate: 0.02 }],
        reactions: [{ id: 'rx', whenChannelId: 'sub-crm', whenMessageTypeId: 'acct-created', emitMessageTypeId: 'cust-updated', emitChannelId: 'crm-events', payload: { customerId: { kind: 'copy', from: 'customerId' }, field: { kind: 'static', value: 'welcome_sent' } } }] },
      { id: 'email', name: 'Email Server', kind: 'messaging', position: { x: 1600, y: 60 }, produces: [], consumes: [{ id: 'c-email', channelId: 'sub-email', ratePerSec: 2, failureRate: 0 }] },
      { id: 'siem', name: 'SIEM', kind: 'function', position: { x: 880, y: 320 }, produces: [], consumes: [] },
      { id: 'audit', name: 'Audit Log', kind: 'function', position: { x: 900, y: 175 }, produces: [], consumes: [{ id: 'c-audit', channelId: 'sub-audit', ratePerSec: 5, failureRate: 0 }] },
      { id: 'databricks', name: 'Databricks', kind: 'analytics', position: { x: 880, y: 560 }, produces: [],
        consumes: [
          { id: 'c-lake', channelId: 'cg-lake', ratePerSec: 10, failureRate: 0 },
          { id: 'c-lake-acct', channelId: 'sub-lake', ratePerSec: 5, failureRate: 0 },
        ] },
      { id: 'batch', name: 'Batch Processor', kind: 'batch', position: { x: 620, y: 700 }, produces: [], consumes: [{ id: 'c-batch', channelId: 'batch-files', ratePerSec: 1, failureRate: 0 }] },
    ],
  };
}
