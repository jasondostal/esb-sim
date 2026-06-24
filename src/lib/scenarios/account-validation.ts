import type { BusModel } from '../engine/model';
import { CURRENT_MODEL_VERSION } from '../engine/model';

/**
 * Account-opening validation & exception handling.
 *
 *   Digital Account Opening creates the account in the core banking system →
 *   emits account.created → a Validation function examines it for business-rule
 *   compliance and stamps an outcome:
 *     - valid        (≈60%) → archived, no action
 *     - autocorrect  (≈25%) → Auto-Correction fixes it and writes the correction
 *                              back to the core
 *     - exception    (≈15%) → logged in MRM for a human to fix in the core
 *
 * The validated event carries `result`; the validation-events topic routes each
 * outcome to its own subscription by FILTER (content-based routing).
 */
export function accountValidationScenario(): BusModel {
  return {
    version: CURRENT_MODEL_VERSION,
    name: 'Account validation & exceptions',
    seed: 1,
    messageTypes: [
      { id: 'acct-created', entity: 'account', action: 'created', intent: 'event', attributes: { accountId: 'string', customerId: 'string' } },
      { id: 'acct-validated', entity: 'account', action: 'validated', intent: 'event', attributes: { accountId: 'string', customerId: 'string', result: 'string' } },
      { id: 'acct-corrected', entity: 'account', action: 'corrected', intent: 'command', attributes: { accountId: 'string' } },
    ],
    channels: [
      { id: 'account-events', name: 'account-events', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0, position: { x: 300, y: 220 } },
      { id: 'to-validation', name: 'to-validation', resourceType: 'sb-subscription', parentId: 'account-events', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 5, position: { x: 540, y: 220 } },

      { id: 'validation-events', name: 'validation-events', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0, position: { x: 1020, y: 220 } },
      { id: 'to-autocorrect', name: 'autocorrect', resourceType: 'sb-subscription', parentId: 'validation-events', filter: { kind: 'correlation', properties: { result: 'autocorrect' } }, capacity: 0, maxDeliveryCount: 5, position: { x: 1280, y: 60 } },
      { id: 'to-exception', name: 'exception', resourceType: 'sb-subscription', parentId: 'validation-events', filter: { kind: 'correlation', properties: { result: 'exception' } }, capacity: 0, maxDeliveryCount: 5, position: { x: 1280, y: 240 } },
      { id: 'to-archive', name: 'valid', resourceType: 'sb-subscription', parentId: 'validation-events', filter: { kind: 'correlation', properties: { result: 'valid' } }, capacity: 0, maxDeliveryCount: 5, position: { x: 1280, y: 400 } },

      { id: 'core-corrections', name: 'core-corrections', resourceType: 'sb-queue', capacity: 0, maxDeliveryCount: 5, position: { x: 1280, y: 560 } },
    ],
    buses: [],
    systems: [
      {
        id: 'dao', name: 'Digital Account Opening', kind: 'origination', position: { x: 40, y: 200 },
        produces: [{ id: 'p-acct', messageTypeId: 'acct-created', channelId: 'account-events', ratePerSec: 1.5, payload: { accountId: { kind: 'sequence', prefix: 'ACCT-' }, customerId: { kind: 'sequence', prefix: 'CUST-' } } }],
        consumes: [],
      },
      {
        id: 'validation', name: 'Validation', kind: 'function', position: { x: 760, y: 200 },
        produces: [],
        consumes: [{ id: 'c-val', channelId: 'to-validation', ratePerSec: 5, failureRate: 0 }],
        reactions: [{
          id: 'rx-validate', whenChannelId: 'to-validation', whenMessageTypeId: 'acct-created',
          emitMessageTypeId: 'acct-validated', emitChannelId: 'validation-events',
          payload: {
            accountId: { kind: 'copy', from: 'accountId' },
            customerId: { kind: 'copy', from: 'customerId' },
            result: { kind: 'choice', choices: [{ value: 'valid', weight: 60 }, { value: 'autocorrect', weight: 25 }, { value: 'exception', weight: 15 }] },
          },
        }],
      },
      {
        id: 'autocorrect', name: 'Auto-Correction', kind: 'function', position: { x: 1540, y: 60 },
        produces: [],
        consumes: [{ id: 'c-ac', channelId: 'to-autocorrect', ratePerSec: 5, failureRate: 0.05 }],
        reactions: [{
          id: 'rx-correct', whenChannelId: 'to-autocorrect', whenMessageTypeId: 'acct-validated',
          emitMessageTypeId: 'acct-corrected', emitChannelId: 'core-corrections',
          payload: { accountId: { kind: 'copy', from: 'accountId' } },
        }],
      },
      { id: 'mrm', name: 'MRM (exceptions)', kind: 'crm', position: { x: 1540, y: 240 }, produces: [], consumes: [{ id: 'c-mrm', channelId: 'to-exception', ratePerSec: 3, failureRate: 0 }] },
      { id: 'archive', name: 'Audit Archive', kind: 'analytics', position: { x: 1540, y: 400 }, produces: [], consumes: [{ id: 'c-arc', channelId: 'to-archive', ratePerSec: 10, failureRate: 0 }] },
      { id: 'dna', name: 'Core Banking', kind: 'core-banking', position: { x: 1540, y: 560 }, produces: [], consumes: [{ id: 'c-core', channelId: 'core-corrections', ratePerSec: 5, failureRate: 0 }] },
    ],
  };
}
