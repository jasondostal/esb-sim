/**
 * Export the Service Bus portion of a model to the Azure Service Bus emulator's
 * Config.json (mcr.microsoft.com/azure-messaging/servicebus-emulator). This lets
 * you design a topology here and then run it on the REAL emulator — the emulator
 * is the accuracy oracle.
 *
 * Only Service Bus entities (sb-queue / sb-topic / sb-subscription) are exported;
 * Event Grid, Event Hubs, Storage Queues and APIM are not Service Bus and are
 * skipped (the caller surfaces that).
 */
import type { BusModel, Channel, FilterRule } from './model';

/** Seconds → ISO-8601 duration (the emulator expects e.g. "PT30S"). */
function iso(seconds: number): string {
  return `PT${Math.max(0, Math.round(seconds))}S`;
}

function ruleFor(filter: FilterRule | undefined) {
  if (!filter || filter.kind === 'all') {
    return { Name: '$Default', Properties: { FilterType: 'Sql', SqlFilter: { SqlExpression: '1=1' } } };
  }
  return {
    Name: 'rule',
    Properties: {
      FilterType: 'Correlation',
      CorrelationFilter: {
        ...(filter.subject ? { Subject: filter.subject } : {}),
        ...(filter.properties && Object.keys(filter.properties).length
          ? { ApplicationProperties: { ...filter.properties } }
          : {}),
      },
    },
  };
}

function entityProps(c: Channel) {
  const p: Record<string, unknown> = {
    MaxDeliveryCount: c.maxDeliveryCount > 0 ? c.maxDeliveryCount : 2000,
    RequiresSession: !!c.session,
  };
  if (c.ttlSeconds && c.ttlSeconds > 0) {
    p.DefaultMessageTimeToLive = iso(c.ttlSeconds);
    p.DeadLetteringOnMessageExpiration = true;
  }
  if (c.dedupWindowSeconds && c.dedupWindowSeconds > 0) {
    p.RequiresDuplicateDetection = true;
    p.DuplicateDetectionHistoryTimeWindow = iso(c.dedupWindowSeconds);
  }
  if (c.autoForwardTo) {
    const target = c.autoForwardTo;
    p.ForwardTo = target;
  }
  return p;
}

export interface AsbExportResult {
  config: unknown;
  skipped: string[]; // names of non-Service-Bus resources not exported
}

export function exportAsbEmulator(model: BusModel, namespace = 'sbemulatorns'): AsbExportResult {
  const queues: unknown[] = [];
  const topics: unknown[] = [];
  const skipped: string[] = [];

  const subsByTopic = new Map<string, Channel[]>();
  for (const c of model.channels) {
    if (c.resourceType === 'sb-subscription' && c.parentId) {
      const list = subsByTopic.get(c.parentId) ?? [];
      list.push(c);
      subsByTopic.set(c.parentId, list);
    }
  }

  for (const c of model.channels) {
    if (c.resourceType === 'sb-queue') {
      queues.push({ Name: c.name, Properties: entityProps(c) });
    } else if (c.resourceType === 'sb-topic') {
      const subs = (subsByTopic.get(c.id) ?? []).map((s) => ({
        Name: s.name,
        Properties: entityProps(s),
        Rules: [ruleFor(s.filter)],
      }));
      topics.push({ Name: c.name, Properties: {}, Subscriptions: subs });
    } else if (c.resourceType !== 'sb-subscription') {
      skipped.push(`${c.name} (${c.resourceType})`);
    }
  }

  const config = {
    UserConfig: {
      Namespaces: [{ Name: namespace, Queues: queues, Topics: topics }],
      Logging: { Type: 'File' },
    },
  };
  return { config, skipped };
}
