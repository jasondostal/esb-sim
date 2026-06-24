import { describe, it, expect } from 'vitest';
import { exportAsbEmulator } from './asb-export';
import { northwindScenario } from '../scenarios/northwind';
import type { BusModel } from './model';

describe('ASB emulator export', () => {
  it('maps SB queues/topics/subscriptions+rules to the emulator config', () => {
    const m: BusModel = {
      version: 2, name: 't', seed: 1, messageTypes: [], buses: [],
      channels: [
        { id: 'q', name: 'orders', resourceType: 'sb-queue', capacity: 0, maxDeliveryCount: 5, session: true, ttlSeconds: 3600, dedupWindowSeconds: 30 },
        { id: 't', name: 'events', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0 },
        { id: 's', name: 'crm', resourceType: 'sb-subscription', parentId: 't', filter: { kind: 'correlation', subject: 'account.created', properties: { region: 'WI' } }, capacity: 0, maxDeliveryCount: 3 },
      ],
      systems: [],
    };
    const { config } = exportAsbEmulator(m) as any;
    const ns = config.UserConfig.Namespaces[0];
    expect(ns.Queues[0].Name).toBe('orders');
    expect(ns.Queues[0].Properties.MaxDeliveryCount).toBe(5);
    expect(ns.Queues[0].Properties.RequiresSession).toBe(true);
    expect(ns.Queues[0].Properties.DefaultMessageTimeToLive).toBe('PT3600S');
    expect(ns.Queues[0].Properties.RequiresDuplicateDetection).toBe(true);

    const topic = ns.Topics[0];
    expect(topic.Name).toBe('events');
    expect(topic.Subscriptions[0].Name).toBe('crm');
    const rule = topic.Subscriptions[0].Rules[0];
    expect(rule.Properties.FilterType).toBe('Correlation');
    expect(rule.Properties.CorrelationFilter.Subject).toBe('account.created');
    expect(rule.Properties.CorrelationFilter.ApplicationProperties.region).toBe('WI');
  });

  it('skips non-Service-Bus resources and reports them', () => {
    const m: BusModel = {
      version: 2, name: 't', seed: 1, messageTypes: [], buses: [],
      channels: [
        { id: 'q', name: 'orders', resourceType: 'sb-queue', capacity: 0, maxDeliveryCount: 5 },
        { id: 'eg', name: 'grid', resourceType: 'eg-topic', capacity: 0, maxDeliveryCount: 0 },
        { id: 'hub', name: 'telemetry', resourceType: 'event-hub', capacity: 0, maxDeliveryCount: 0 },
      ],
      systems: [],
    };
    const { config, skipped } = exportAsbEmulator(m) as any;
    expect(config.UserConfig.Namespaces[0].Queues).toHaveLength(1);
    expect(skipped.join(' ')).toMatch(/grid/);
    expect(skipped.join(' ')).toMatch(/telemetry/);
  });

  it('exports the default scenario without throwing', () => {
    const { config } = exportAsbEmulator(northwindScenario()) as any;
    expect(config.UserConfig.Namespaces[0].Topics.length).toBeGreaterThan(0);
  });
});
