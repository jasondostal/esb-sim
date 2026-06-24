/**
 * The bus model — the serializable description of a topology.
 *
 * This is the document the tool edits (drag-drop canvas, property panels) and
 * persists as JSON. It is intentionally plain data: no behavior, no class
 * instances, no cycles — just IDs referencing IDs — so an LLM (or a human) can
 * read and edit it directly, and so it round-trips losslessly through JSON.
 *
 * The engine (engine.ts) takes one of these and *runs* it. The model never
 * holds runtime state (queue contents, counters); that lives in the engine.
 */

/**
 * Message intent (the canonical EIP triad):
 *  - event:    "something happened", broadcast to whoever cares, can't be
 *              rejected. Belongs on a topic. Named past-tense (account.created).
 *  - command:  "do this", sent to one owner, can be rejected. Belongs on a
 *              queue. Named imperative (account.create).
 *  - document: a data transfer with no implied event/command semantics.
 */
export type MessageIntent = 'event' | 'command' | 'document';

/** A message TYPE: an entity + an action, plus a payload attribute schema. */
export interface MessageType {
  id: string;
  /** Business entity, e.g. "customer", "account", "card". */
  entity: string;
  /** What happened / what to do. Past-tense for events ("created"), imperative for commands ("create"). */
  action: string;
  intent: MessageIntent;
  /** Payload shape: attribute name -> primitive type. */
  attributes: Record<string, AttributeType>;
}

export type AttributeType = 'string' | 'number' | 'boolean' | 'date';

/** A concrete payload value carried by a message instance. */
export type AttributeValue = string | number | boolean;

/**
 * How to produce a payload value for an attribute when a message is emitted.
 *  - static:   a fixed value.
 *  - sequence: prefix + a monotonically increasing counter (e.g. "CUST-1").
 *  - copy:     copy the value from the triggering message's payload (reactions
 *              only) — this is how a value traces through a causal chain.
 *  - auto:     derive a placeholder from the attribute's declared type.
 */
export type ValueSpec =
  | { kind: 'static'; value: AttributeValue }
  | { kind: 'sequence'; prefix?: string }
  | { kind: 'copy'; from: string }
  | { kind: 'choice'; choices: Array<{ value: AttributeValue; weight?: number }> }
  | { kind: 'auto' };

/** Optional per-attribute value specs for an emitted message. */
export type PayloadSpec = Record<string, ValueSpec>;

/** Canvas position for a node (diagram view state, persisted with the model). */
export interface Position {
  x: number;
  y: number;
}

/**
 * The Azure messaging resource types the engine models. (Phase 1 implements the
 * Service Bus family fully; the others are recognized and rendered, with their
 * behaviors landing in later phases.)
 *  - sb-queue:        Service Bus queue — point-to-point, competing consumers.
 *  - sb-topic:        Service Bus topic — routes to its subscriptions by filter.
 *  - sb-subscription: child of a topic — has a filter + its own settings + DLQ.
 *  - storage-queue:   simple queue (visibility timeout, dequeue count).
 *  - eg-topic:        Event Grid topic — push routing.
 *  - eg-subscription: Event Grid event subscription — filter + retry + deadletter.
 *  - event-hub:       partitioned streaming log.
 *  - event-hub-consumer-group: independent reader (offset) on a hub.
 */
export type ResourceType =
  | 'sb-queue'
  | 'sb-topic'
  | 'sb-subscription'
  | 'storage-queue'
  | 'eg-topic'
  | 'eg-subscription'
  | 'event-hub'
  | 'event-hub-consumer-group'
  | 'apim';

/**
 * A subscription/event-subscription filter. Evaluated over a message's subject
 * (its type label, e.g. "account.created") and application properties (payload).
 *  - all:         catch-all (the default $Default rule).
 *  - correlation: cheap equality match on subject and/or specific properties
 *                 (Service Bus CorrelationFilter / Event Grid simple filter).
 */
export type FilterRule =
  | { kind: 'all' }
  | { kind: 'correlation'; subject?: string; properties?: Record<string, AttributeValue> };

/**
 * A messaging resource (an Azure entity). Holds in-flight messages where
 * applicable; topics route to their subscriptions rather than buffering.
 * Every sb-queue and sb-subscription has an INTRINSIC dead-letter sub-queue
 * (no separate node) — messages that exhaust maxDeliveryCount land there, and
 * a consumer can drain it (ConsumerBinding.fromDlq).
 */
export interface Channel {
  id: string;
  name: string;
  resourceType: ResourceType;
  /** For sb-subscription / eg-subscription / consumer-group: the parent topic/hub id. */
  parentId?: string;
  /** For subscriptions: which messages this subscription accepts. */
  filter?: FilterRule;
  /** Max in-flight depth; further enqueues are rejected (quota). 0 = unbounded. */
  capacity: number;
  /** Delivery attempts before a message is dead-lettered to the intrinsic DLQ. <=0 disables. */
  maxDeliveryCount: number;
  /** Attribute name that scopes ordering/sessions (e.g. "customerId"). */
  orderingKey?: string;
  /** Sessions: same-key messages pinned to one consumer, retried head-of-line. */
  session?: boolean;
  /** Time-to-live (seconds). Messages older than this are dead-lettered (expired). 0/undef = none. */
  ttlSeconds?: number;
  /**
   * Peek-lock lock-expiry rate (0..1): the chance a delivered message's lock
   * expires before the consumer completes, causing REDELIVERY — an at-least-once
   * duplicate. Models Azure Service Bus peek-lock without a full latency model.
   */
  lockExpiryRate?: number;
  /** Duplicate detection window (seconds): drop re-sent messages with the same dedupKey within it. */
  dedupWindowSeconds?: number;
  /** Attribute used as the dedup id (the message's MessageId equivalent). */
  dedupKey?: string;
  /** Auto-forward: messages enqueued here are immediately forwarded to this resource. */
  autoForwardTo?: string;
  /** Event Grid event-subscription: the push endpoint (a system or a resource id). */
  endpoint?: string;
  /** Event Grid: probability the endpoint rejects a pushed event (0..1) → retry. */
  pushFailureRate?: number;
  /** Event Grid: where to dead-letter after retries exhaust (a storage resource = blob); else dropped. */
  deadLetterTo?: string;
  /** Event Hub: number of partitions (parallel ordered lanes; partition key = orderingKey). */
  partitionCount?: number;
  /** Event Hub: retention window in seconds (informational; replay deferred). */
  retentionSeconds?: number;
  /** APIM: the backend system requests are routed to (synchronous read-side). */
  backend?: string;
  /** APIM: synchronous requests per second. */
  requestRate?: number;
  /** APIM: probability the backend returns an error (5xx) for a request (0..1). */
  backendErrorRate?: number;
  position?: Position;
}

/** A 'bus' is a visual/organizational grouping of channels (a namespace). */
export interface Bus {
  id: string;
  name: string;
  channelIds: string[];
}

/**
 * A System is an application that produces and/or consumes messages:
 * core banking, digital account opening, a CRM, etc.
 */
export interface System {
  id: string;
  name: string;
  kind: string; // free-form: "core-banking", "dao", "crm", ...
  produces: ProducerBinding[];
  consumes: ConsumerBinding[];
  reactions?: ReactionRule[];
  /** Outage flag: a down system stops producing and consuming (fault injection). */
  down?: boolean;
  position?: Position;
}

/** "This system emits messages of type X into channel Y at rate R/sec." */
export interface ProducerBinding {
  id: string;
  messageTypeId: string;
  channelId: string;
  ratePerSec: number;
  /** Optional value specs for the emitted payload (missing attrs default to auto). */
  payload?: PayloadSpec;
  /** Fraction of emitted messages that are "poison" (bad records that always fail). 0..1. */
  poisonRate?: number;
}

/**
 * A reaction makes a system EMIT in response to what it CONSUMES — the
 * mechanism behind causal cascades. When the system successfully consumes a
 * message matching `whenChannelId` (optionally filtered to `whenMessageTypeId`),
 * it emits a `emitMessageTypeId` message to `emitChannelId`. The emitted message
 * inherits the triggering message's correlationId and sets causationId to it, so
 * a single fired event can be traced through the whole downstream chain.
 */
export interface ReactionRule {
  id: string;
  whenChannelId: string;
  whenMessageTypeId?: string;
  emitMessageTypeId: string;
  emitChannelId: string;
  /** How to build the emitted payload (e.g. copy customerId from the trigger). */
  payload?: PayloadSpec;
}

/** "This system drains channel Y at rate R/sec, failing a fraction of them." */
export interface ConsumerBinding {
  id: string;
  channelId: string;
  ratePerSec: number;
  /** Probability a processed message fails and is retried/dead-lettered. 0..1. */
  failureRate: number;
  /**
   * Systems this consumer calls while processing. If ANY is down, processing
   * fails (the message retries / dead-letters) — a correlated dependency
   * cascade, distinct from the independent random failureRate.
   */
  dependsOn?: string[];
  /** Drain the resource's intrinsic dead-letter sub-queue instead of its main buffer. */
  fromDlq?: boolean;
}

/** The whole document. */
export interface BusModel {
  /** Schema version for forward-compatible migrations. */
  version: number;
  name: string;
  seed: number;
  messageTypes: MessageType[];
  channels: Channel[];
  buses: Bus[];
  systems: System[];
}

export const CURRENT_MODEL_VERSION = 2;

/** True for resources that route to children rather than buffering (topics, hubs). */
export function isTopicResource(t: ResourceType): boolean {
  return t === 'sb-topic' || t === 'eg-topic' || t === 'event-hub';
}

/** True for child resources that a parent routes into (subscriptions, consumer groups). */
export function isChildResource(t: ResourceType): boolean {
  return t === 'sb-subscription' || t === 'eg-subscription' || t === 'event-hub-consumer-group';
}

/** True for resources a consumer can read from (queues, subscriptions, consumer-groups). */
export function isReadable(resourceType: ResourceType): boolean {
  return (
    resourceType === 'sb-queue' ||
    resourceType === 'sb-subscription' ||
    resourceType === 'storage-queue' ||
    resourceType === 'event-hub-consumer-group'
  );
}

/** A short human label for a resource type, e.g. "SB queue". */
export function resourceTypeLabel(t: ResourceType): string {
  return {
    'sb-queue': 'SB queue',
    'sb-topic': 'SB topic',
    'sb-subscription': 'subscription',
    'storage-queue': 'storage queue',
    'eg-topic': 'Event Grid topic',
    'eg-subscription': 'event subscription',
    'event-hub': 'Event Hub',
    'event-hub-consumer-group': 'consumer group',
    apim: 'API Management',
  }[t];
}

/** A convenient empty model. */
export function emptyModel(name = 'Untitled bus'): BusModel {
  return {
    version: CURRENT_MODEL_VERSION,
    name,
    seed: 1,
    messageTypes: [],
    channels: [],
    buses: [],
    systems: [],
  };
}

/** Display label for a message type, e.g. "account.create". */
export function messageTypeLabel(mt: MessageType): string {
  return `${mt.entity}.${mt.action}`;
}
