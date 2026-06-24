/**
 * The simulation engine — the generic kernel that "runs the bus".
 *
 * Takes a plain BusModel (an Azure-style topology of messaging resources) and
 * advances it through simulated time via tick(dt). Deterministic (seeded PRNG +
 * deterministic message ids), holds all runtime state itself, exposes
 * counters/depths/alerts and a transit log for inspection.
 *
 * Resource model (Phase 1 — Service Bus):
 *  - sb-queue:        a buffer; competing consumers; intrinsic dead-letter sub-queue.
 *  - sb-topic:        no buffer; on publish, routes a copy to each child
 *                     sb-subscription whose FILTER matches the message.
 *  - sb-subscription: a buffer (consumers read it); its own filter + DLQ + sessions.
 *
 * Messages carry an envelope (id, order, subject, correlationId, causationId) +
 * application properties (payload) that filters evaluate. Systems REACT to what
 * they consume, so a fired event cascades causally and can be traced.
 *
 * Accounting (the conservation test):
 *   born === consumed + discarded + inFlight   (inFlight includes DLQ buffers)
 */
import { Prng } from './prng';
import {
  messageTypeLabel,
  isTopicResource,
  isChildResource,
  type AttributeType,
  type AttributeValue,
  type BusModel,
  type Channel,
  type ConsumerBinding,
  type FilterRule,
  type MessageType,
  type PayloadSpec,
  type ProducerBinding,
  type System,
} from './model';

export interface Message {
  id: string;
  typeId: string;
  /** Subject / label — the type's "entity.action", used by filters. */
  subject: string;
  /** Monotonic production order, for detecting out-of-order processing. */
  order: number;
  correlationId: string;
  causationId: string | null;
  payload: Record<string, AttributeValue>;
  deliveries: number;
  poison?: boolean;
  /** Sim time the message entered its current buffer (for TTL). */
  enqueuedAt: number;
  /** A redelivered at-least-once duplicate (peek-lock lock expiry). */
  isDuplicate?: boolean;
}

export interface Transit {
  seq: number;
  kind: 'produce' | 'deliver' | 'react' | 'inject' | 'route';
  edgeId: string | null;
  fromNodeId: string;
  toNodeId: string;
  messageId: string;
  causationId: string | null;
  correlationId: string;
  typeId: string;
  payload: Record<string, AttributeValue>;
  time: number;
}

interface ChannelRuntime {
  def: Channel;
  buffer: Message[]; // main (queue / subscription); topics stay empty
  dlq: Message[]; // intrinsic dead-letter sub-queue
  enqueued: number;
  consumed: number;
  deadLettered: number;
  rejected: number;
  dedupSeen: Map<string, number>; // dedup key -> last-seen sim time
}

interface ProducerRuntime {
  systemId: string;
  binding: ProducerBinding;
  credit: number;
  published: number;
}

interface ConsumerRuntime {
  systemId: string;
  binding: ConsumerBinding;
  credit: number;
  consumed: number;
  lastOrderByKey: Map<string, number>;
  outOfOrder: number;
  lastOooKey: string;
  duplicates: number;
}

export interface EngineTotals {
  published: number;
  born: number;
  consumed: number;
  deadLettered: number;
  discarded: number;
  rejected: number;
  inFlight: number;
  deduped: number;
  duplicates: number;
}

export interface ChannelStats {
  depth: number;
  dlqDepth: number;
  enqueued: number;
  consumed: number;
  deadLettered: number;
}

export interface SystemStats {
  published: number;
  consumed: number;
  outOfOrder: number;
}

export interface ApimStats {
  requests: number;
  success: number;
  errors: number;
  timeouts: number;
}

export interface Alert {
  level: 'amber' | 'red';
  nodeId: string;
  kind: 'down' | 'dependency' | 'backlog' | 'dlq' | 'rejects' | 'ordering' | 'duplicate';
  message: string;
  value?: number;
}

interface HealthSample {
  second: number;
  ch: Map<string, { depth: number; rejected: number }>;
}

const BACKLOG_AMBER = 40;
const BACKLOG_RED = 150;
const BACKLOG_GROWTH = 25;

export class Engine {
  time = 0;
  /** When true, autonomous producers don't emit (so a single fired event can be inspected). */
  producersPaused = false;

  private prng: Prng;
  private channels = new Map<string, ChannelRuntime>();
  private producers: ProducerRuntime[] = [];
  private consumers: ConsumerRuntime[] = [];
  private systemsById = new Map<string, System>();
  private typesById = new Map<string, MessageType>();
  /** topicId -> its subscriptions (routing order). */
  private topicSubs = new Map<string, ChannelRuntime[]>();
  /** resourceId -> consumers competing on its main buffer (for session owner routing). */
  private channelConsumers = new Map<string, ConsumerRuntime[]>();
  private rrCursor = 0;

  /** Events successfully pushed to a system endpoint (Event Grid), by system id. */
  private pushConsumed = new Map<string, number>();
  /** APIM synchronous request stats + accrual, by apim resource id. */
  private apim = new Map<string, ApimStats & { credit: number }>();
  private msgSeq = 0;
  private transitSeq = 0;
  private seqCounters = new Map<string, number>();
  private pendingTransits: Transit[] = [];
  private samples: HealthSample[] = [];
  private lastSecond = -1;

  private _published = 0;
  private _born = 0;
  private _consumed = 0;
  private _deadLettered = 0;
  private _discarded = 0;
  private _rejected = 0;
  private _outOfOrder = 0;
  private _deduped = 0;
  private _duplicates = 0;

  constructor(private model: BusModel) {
    this.prng = new Prng(model.seed);
    this.build();
  }

  // -- setup ----------------------------------------------------------------

  private build() {
    for (const t of this.model.messageTypes) this.typesById.set(t.id, t);
    for (const c of this.model.channels) {
      this.channels.set(c.id, {
        def: c, buffer: [], dlq: [], enqueued: 0, consumed: 0, deadLettered: 0, rejected: 0,
        dedupSeen: new Map(),
      });
    }
    // wire topic/hub -> children (SB & EG subscriptions, Event Hub consumer groups)
    for (const c of this.model.channels) {
      if (isChildResource(c.resourceType) && c.parentId) {
        const list = this.topicSubs.get(c.parentId) ?? [];
        list.push(this.channels.get(c.id)!);
        this.topicSubs.set(c.parentId, list);
      }
    }
    for (const s of this.model.systems) {
      this.systemsById.set(s.id, s);
      for (const p of s.produces) {
        this.producers.push({ systemId: s.id, binding: p, credit: 0, published: 0 });
      }
      for (const c of s.consumes) {
        const cr: ConsumerRuntime = {
          systemId: s.id, binding: c, credit: 0, consumed: 0,
          lastOrderByKey: new Map(), outOfOrder: 0, lastOooKey: '', duplicates: 0,
        };
        this.consumers.push(cr);
        if (!c.fromDlq) {
          const peers = this.channelConsumers.get(c.channelId) ?? [];
          peers.push(cr);
          this.channelConsumers.set(c.channelId, peers);
        }
      }
    }
  }

  reset() {
    this.time = 0;
    this.producersPaused = false;
    this.prng = new Prng(this.model.seed);
    this.channels.clear();
    this.producers = [];
    this.consumers = [];
    this.systemsById.clear();
    this.typesById.clear();
    this.topicSubs.clear();
    this.channelConsumers.clear();
    this.pushConsumed.clear();
    this.apim.clear();
    this.rrCursor = 0;
    this.msgSeq = 0;
    this.transitSeq = 0;
    this.seqCounters.clear();
    this.pendingTransits = [];
    this.samples = [];
    this.lastSecond = -1;
    this._published = 0;
    this._born = 0;
    this._consumed = 0;
    this._deadLettered = 0;
    this._discarded = 0;
    this._rejected = 0;
    this._outOfOrder = 0;
    this._deduped = 0;
    this._duplicates = 0;
    this.build();
  }

  // -- the clock ------------------------------------------------------------

  tick(dt: number) {
    if (dt <= 0) return;
    this.time += dt;
    this.produce(dt);
    this.expireTtl();
    this.autoForward();
    this.pushDeliver();
    this.consume(dt);
    this.apimTick(dt);
    this.sampleHealth();
  }

  /**
   * APIM synchronous request/reply (the CQRS read-side). Each apim resource
   * issues requests to its backend system: if the backend is down the request
   * times out; a backendErrorRate fraction return 5xx; the rest succeed.
   */
  private apimTick(dt: number) {
    for (const rt of this.channels.values()) {
      if (rt.def.resourceType !== 'apim') continue;
      const st = this.apim.get(rt.def.id) ?? { requests: 0, success: 0, errors: 0, timeouts: 0, credit: 0 };
      st.credit += (rt.def.requestRate ?? 0) * dt;
      while (st.credit >= 1) {
        st.credit -= 1;
        st.requests++;
        const backend = rt.def.backend;
        if (backend && this.isDown(backend)) st.timeouts++;
        else if (this.prng.chance(rt.def.backendErrorRate ?? 0)) st.errors++;
        else st.success++;
      }
      this.apim.set(rt.def.id, st);
    }
  }

  apimStats(apimId: string): ApimStats {
    const s = this.apim.get(apimId);
    return s ? { requests: s.requests, success: s.success, errors: s.errors, timeouts: s.timeouts } : { requests: 0, success: 0, errors: 0, timeouts: 0 };
  }

  /**
   * Event Grid push delivery: each eg-subscription pushes its buffered events to
   * its endpoint (a system or a resource) at full rate. Endpoint failures retry
   * up to maxDeliveryCount, then dead-letter to a blob (deadLetterTo) or drop.
   */
  private pushDeliver() {
    for (const rt of this.channels.values()) {
      if (rt.def.resourceType !== 'eg-subscription' || rt.buffer.length === 0) continue;
      const endpointId = rt.def.endpoint;
      const targetResRaw = endpointId ? this.channels.get(endpointId) : undefined;
      // a routing resource (topic/hub) can't be a direct buffer endpoint — hold
      const targetRes = targetResRaw && !isTopicResource(targetResRaw.def.resourceType) ? targetResRaw : undefined;
      const endpointSys = endpointId ? this.systemsById.get(endpointId) : undefined;
      const events = rt.buffer;
      rt.buffer = [];
      for (const ev of events) {
        if (targetRes) {
          // push to a resource endpoint (e.g. EG → Service Bus queue): a move
          if (this.atCapacity(targetRes, targetRes.buffer.length)) { rt.buffer.push(ev); continue; }
          ev.enqueuedAt = this.time;
          targetRes.buffer.push(ev);
          targetRes.enqueued++;
          this.logTransit({ kind: 'route', edgeId: `e:push:${rt.def.id}`, fromNodeId: rt.def.id, toNodeId: endpointId!, msg: ev });
        } else if (endpointSys) {
          if (this.isDown(endpointId!)) { rt.buffer.push(ev); continue; } // endpoint down → retry later
          ev.deliveries++;
          if (!this.prng.chance(rt.def.pushFailureRate ?? 0)) {
            rt.consumed++;
            this._consumed++;
            this.pushConsumed.set(endpointId!, (this.pushConsumed.get(endpointId!) ?? 0) + 1);
            this.logTransit({ kind: 'deliver', edgeId: `e:push:${rt.def.id}`, fromNodeId: rt.def.id, toNodeId: endpointId!, msg: ev });
            this.react(endpointId!, rt.def.id, ev);
          } else {
            const max = rt.def.maxDeliveryCount;
            if (max > 0 && ev.deliveries >= max) this.egDeadLetter(rt, ev);
            else rt.buffer.push(ev);
          }
        } else {
          rt.buffer.push(ev); // no endpoint configured → hold
        }
      }
    }
  }

  private egDeadLetter(rt: ChannelRuntime, ev: Message) {
    const dl = rt.def.deadLetterTo ? this.channels.get(rt.def.deadLetterTo) : undefined;
    if (!dl) {
      this._discarded++; // no dead-letter blob configured → dropped
      return;
    }
    ev.deliveries = 0;
    ev.enqueuedAt = this.time;
    dl.buffer.push(ev);
    dl.enqueued++;
    rt.deadLettered++;
    this._deadLettered++;
  }

  /** Move messages older than their resource's TTL to the intrinsic DLQ. */
  private expireTtl() {
    for (const rt of this.channels.values()) {
      const ttl = rt.def.ttlSeconds;
      if (!ttl || ttl <= 0 || rt.buffer.length === 0) continue;
      const keep: Message[] = [];
      const storage = rt.def.resourceType === 'storage-queue';
      for (const m of rt.buffer) {
        if (this.time - m.enqueuedAt > ttl) {
          if (storage) {
            this._discarded++; // storage queues drop expired messages (no DLQ)
          } else {
            rt.deadLettered++;
            this._deadLettered++;
            m.deliveries = 0;
            m.enqueuedAt = this.time;
            rt.dlq.push(m);
          }
        } else {
          keep.push(m);
        }
      }
      rt.buffer = keep;
    }
  }

  /**
   * Forward messages from auto-forward resources to their target (a queue or
   * subscription). A pure move (born unchanged); backpressure if the target is
   * full. Topic targets are skipped (validated/linted elsewhere).
   */
  private autoForward() {
    for (const rt of this.channels.values()) {
      const targetId = rt.def.autoForwardTo;
      if (!targetId || rt.buffer.length === 0) continue;
      const target = this.channels.get(targetId);
      if (!target || target.def.resourceType === 'sb-topic' || target.def.resourceType === 'eg-topic') continue;
      const moving = rt.buffer;
      rt.buffer = [];
      for (const m of moving) {
        if (this.atCapacity(target, target.buffer.length)) {
          rt.buffer.push(m); // backpressure: leave at source
          continue;
        }
        m.enqueuedAt = this.time;
        target.buffer.push(m);
        target.enqueued++;
        this.logTransit({ kind: 'route', edgeId: `e:fwd:${rt.def.id}`, fromNodeId: rt.def.id, toNodeId: targetId, msg: m });
      }
    }
  }

  private sampleHealth() {
    const sec = Math.floor(this.time);
    if (sec <= this.lastSecond) return;
    this.lastSecond = sec;
    const ch = new Map<string, { depth: number; rejected: number }>();
    for (const c of this.channels.values())
      ch.set(c.def.id, { depth: c.buffer.length, rejected: c.rejected });
    this.samples.push({ second: sec, ch });
    if (this.samples.length > 6) this.samples.shift();
  }

  private produce(dt: number) {
    if (this.producersPaused) return; // fire-one inspection: only the injected event flows
    for (const p of this.producers) {
      if (this.isDown(p.systemId)) continue;
      p.credit += p.binding.ratePerSec * dt;
      while (p.credit >= 1) {
        p.credit -= 1;
        p.published++;
        this._published++;
        const poison = this.prng.chance(p.binding.poisonRate ?? 0);
        const msg = this.newMessage(p.binding.messageTypeId, null, null, p.binding.payload);
        msg.poison = poison;
        this.publish(p.binding.channelId, msg, {
          kind: 'produce', edgeId: `e:prod:${p.binding.id}`, fromNodeId: p.systemId,
        });
      }
    }
  }

  private isDown(systemId: string): boolean {
    return this.systemsById.get(systemId)?.down === true;
  }

  /** Deliver a message to a resource: queue/subscription buffer, or topic routing. */
  private publish(
    channelId: string,
    msg: Message,
    transit: { kind: Transit['kind']; edgeId: string | null; fromNodeId: string },
  ) {
    const rt = this.channels.get(channelId);
    if (!rt) return;
    this.logTransit({ ...transit, toNodeId: channelId, msg });

    // duplicate detection (drop a re-sent message within the dedup window)
    if (this.dedupDrop(rt, msg)) {
      this._deduped++;
      return;
    }

    if (isTopicResource(rt.def.resourceType)) {
      const subs = this.topicSubs.get(channelId) ?? [];
      for (const sub of subs) {
        if (!this.matchFilter(sub.def.filter, msg)) continue;
        if (this.atCapacity(sub, sub.buffer.length)) {
          this._rejected++;
          sub.rejected++;
          continue;
        }
        const copy = this.copyMessage(msg);
        copy.enqueuedAt = this.time;
        copy.isDuplicate = msg.isDuplicate;
        sub.buffer.push(copy);
        sub.enqueued++;
        this._born++;
        this.logTransit({
          kind: 'route', edgeId: `e:route:${sub.def.id}`, fromNodeId: channelId, toNodeId: sub.def.id, msg,
        });
      }
      return;
    }

    if (this.atCapacity(rt, rt.buffer.length)) {
      this._rejected++;
      rt.rejected++;
      return;
    }
    msg.enqueuedAt = this.time;
    rt.buffer.push(msg);
    rt.enqueued++;
    this._born++;
  }

  /** True if duplicate-detection should drop this message (same dedupKey within the window). */
  private dedupDrop(rt: ChannelRuntime, msg: Message): boolean {
    const w = rt.def.dedupWindowSeconds;
    const k = rt.def.dedupKey;
    if (!w || w <= 0 || !k) return false;
    const key = this.keyOf(msg, k);
    const last = rt.dedupSeen.get(key);
    if (last !== undefined && this.time - last < w) return true;
    rt.dedupSeen.set(key, this.time);
    return false;
  }

  private atCapacity(rt: ChannelRuntime, depth: number): boolean {
    return rt.def.capacity > 0 && depth >= rt.def.capacity;
  }

  /** A Service Bus correlation/SQL-lite filter over subject + properties. */
  private matchFilter(filter: FilterRule | undefined, msg: Message): boolean {
    if (!filter || filter.kind === 'all') return true;
    if (filter.subject && filter.subject !== msg.subject) return false;
    if (filter.properties) {
      for (const [k, v] of Object.entries(filter.properties)) {
        if (msg.payload[k] !== v) return false;
      }
    }
    return true;
  }

  private consume(dt: number) {
    for (const c of this.consumers) c.credit += c.binding.ratePerSec * dt;

    const n = this.consumers.length;
    let progressed = n > 0;
    while (progressed) {
      progressed = false;
      for (let k = 0; k < n; k++) {
        const idx = (this.rrCursor + k) % n;
        const c = this.consumers[idx];
        if (c.credit < 1) continue;
        if (this.isDown(c.systemId)) continue;
        const rt = this.channels.get(c.binding.channelId);
        if (!rt) continue;
        const buf = c.binding.fromDlq ? rt.dlq : rt.buffer;
        if (buf.length === 0) continue;
        const msg = this.pickMessage(rt, c, buf);
        if (msg === null) continue;

        c.credit -= 1;
        msg.deliveries++;
        const depDown = c.binding.dependsOn?.some((id) => this.isDown(id)) ?? false;
        const failed = msg.poison || depDown || this.prng.chance(c.binding.failureRate);
        if (!failed) {
          c.consumed++;
          rt.consumed++;
          this._consumed++;
          if (msg.isDuplicate) {
            c.duplicates++;
            this._duplicates++;
          }
          this.checkOrder(rt, c, msg);
          this.logTransit({
            kind: 'deliver', edgeId: `e:cons:${c.binding.id}`,
            fromNodeId: c.binding.channelId, toNodeId: c.systemId, msg,
          });
          this.react(c.systemId, c.binding.channelId, msg);
          // peek-lock: lock expires before completion -> redelivered duplicate
          // (a redelivery itself completes; it doesn't spawn further duplicates)
          if (!c.binding.fromDlq && !msg.isDuplicate && rt.def.lockExpiryRate && this.prng.chance(rt.def.lockExpiryRate)) {
            const dup = this.copyMessage(msg);
            dup.isDuplicate = true;
            dup.enqueuedAt = this.time;
            buf.push(dup);
            rt.enqueued++;
            this._born++;
          }
        } else {
          const max = rt.def.maxDeliveryCount;
          if (max > 0 && msg.deliveries >= max) {
            this.deadLetter(rt, msg);
          } else if (rt.def.session) {
            buf.unshift(msg);
          } else {
            buf.push(msg);
          }
        }
        this.rrCursor = (idx + 1) % n;
        progressed = true;
        break;
      }
    }

    for (const c of this.consumers) if (c.credit > 1) c.credit = 1;
  }

  /** Select the next message for a consumer, honoring session key-ownership. */
  private pickMessage(rt: ChannelRuntime, c: ConsumerRuntime, buf: Message[]): Message | null {
    if (rt.def.session && rt.def.orderingKey && !c.binding.fromDlq) {
      const peers = this.channelConsumers.get(rt.def.id);
      if (peers && peers.length > 1) {
        const myIdx = peers.indexOf(c);
        for (let i = 0; i < buf.length; i++) {
          const key = this.keyOf(buf[i], rt.def.orderingKey);
          if (this.ownerIndex(key, peers.length) === myIdx) return buf.splice(i, 1)[0];
        }
        return null;
      }
    }
    return buf.shift() ?? null;
  }

  private checkOrder(rt: ChannelRuntime, c: ConsumerRuntime, msg: Message) {
    const ok = rt.def.orderingKey;
    if (!ok || c.binding.fromDlq) return;
    const key = this.keyOf(msg, ok);
    const last = c.lastOrderByKey.get(key);
    if (last !== undefined && msg.order < last) {
      c.outOfOrder++;
      this._outOfOrder++;
      c.lastOooKey = key;
    }
    if (last === undefined || msg.order > last) c.lastOrderByKey.set(key, msg.order);
  }

  private keyOf(msg: Message, attr: string): string {
    return String(msg.payload[attr] ?? '');
  }

  private ownerIndex(key: string, n: number): number {
    let h = 5381;
    for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) | 0;
    return Math.abs(h) % n;
  }

  /** Fire any reactions a system has for a message it just consumed. */
  private react(systemId: string, channelId: string, trigger: Message) {
    const sys = this.systemsById.get(systemId);
    if (!sys?.reactions) return;
    for (const r of sys.reactions) {
      if (r.whenChannelId !== channelId) continue;
      if (r.whenMessageTypeId && r.whenMessageTypeId !== trigger.typeId) continue;
      const emitted = this.newMessage(r.emitMessageTypeId, trigger.correlationId, trigger.id, r.payload, trigger);
      this.publish(r.emitChannelId, emitted, {
        kind: 'react', edgeId: `e:react:${r.id}`, fromNodeId: systemId,
      });
    }
  }

  /** Dead-letter to the resource's intrinsic DLQ. */
  private deadLetter(rt: ChannelRuntime, msg: Message) {
    rt.deadLettered++;
    this._deadLettered++;
    msg.deliveries = 0;
    rt.dlq.push(msg);
  }

  fireEvent(
    channelId: string,
    typeId: string,
    payload?: Record<string, AttributeValue>,
    opts?: { poison?: boolean },
    spec?: PayloadSpec,
    origin?: { systemId: string; bindingId: string },
  ): Message {
    const msg = this.newMessage(typeId, null, null, spec);
    if (payload) msg.payload = { ...msg.payload, ...payload };
    if (opts?.poison) msg.poison = true;
    // Fired from a producer → animate the real publish edge (system → channel)
    // as the first hop. Custom/ad-hoc fires land straight on the channel.
    const transit = origin
      ? { kind: 'produce' as const, edgeId: `e:prod:${origin.bindingId}`, fromNodeId: origin.systemId }
      : { kind: 'inject' as const, edgeId: null, fromNodeId: channelId };
    this.publish(channelId, msg, transit);
    return msg;
  }

  // -- message + payload construction ---------------------------------------

  private newMessage(
    typeId: string,
    correlationId: string | null,
    causationId: string | null,
    spec: PayloadSpec | undefined,
    source?: Message,
  ): Message {
    const order = ++this.msgSeq;
    const id = `m${order}`;
    const type = this.typesById.get(typeId);
    const payload = type ? this.buildPayload(type, spec, source) : {};
    return {
      id, typeId,
      subject: type ? messageTypeLabel(type) : typeId,
      order,
      correlationId: correlationId ?? id,
      causationId,
      payload,
      deliveries: 0,
      enqueuedAt: this.time,
    };
  }

  private copyMessage(msg: Message): Message {
    return { ...msg, payload: { ...msg.payload }, deliveries: 0 };
  }

  private buildPayload(
    type: MessageType,
    spec: PayloadSpec | undefined,
    source?: Message,
  ): Record<string, AttributeValue> {
    const out: Record<string, AttributeValue> = {};
    for (const [attr, attrType] of Object.entries(type.attributes)) {
      out[attr] = this.valueFor(attr, attrType, spec?.[attr], source);
    }
    return out;
  }

  private valueFor(
    attr: string,
    attrType: AttributeType,
    vs: PayloadSpec[string] | undefined,
    source?: Message,
  ): AttributeValue {
    if (!vs || vs.kind === 'auto') return this.autoValue(attr, attrType);
    switch (vs.kind) {
      case 'static':
        return vs.value;
      case 'sequence':
        return `${vs.prefix ?? `${attr}-`}${this.nextSeq(`seq:${attr}`)}`;
      case 'copy':
        return source?.payload[vs.from] ?? this.autoValue(attr, attrType);
      case 'choice': {
        const choices = vs.choices ?? [];
        if (choices.length === 0) return this.autoValue(attr, attrType);
        const total = choices.reduce((a, c) => a + (c.weight ?? 1), 0);
        let r = this.prng.next() * total;
        for (const c of choices) {
          r -= c.weight ?? 1;
          if (r < 0) return c.value;
        }
        return choices[choices.length - 1].value;
      }
    }
  }

  private autoValue(attr: string, attrType: AttributeType): AttributeValue {
    const n = this.nextSeq(`auto:${attr}`);
    switch (attrType) {
      case 'number':
        return n;
      case 'boolean':
        return n % 2 === 0;
      case 'date':
        return `2026-01-${String((n % 28) + 1).padStart(2, '0')}`;
      default:
        return `${attr}-${n}`;
    }
  }

  private nextSeq(key: string): number {
    const n = (this.seqCounters.get(key) ?? 0) + 1;
    this.seqCounters.set(key, n);
    return n;
  }

  // -- transit log ----------------------------------------------------------

  private logTransit(t: {
    kind: Transit['kind'];
    edgeId: string | null;
    fromNodeId: string;
    toNodeId: string;
    msg: Message;
  }) {
    this.pendingTransits.push({
      seq: ++this.transitSeq,
      kind: t.kind, edgeId: t.edgeId, fromNodeId: t.fromNodeId, toNodeId: t.toNodeId,
      messageId: t.msg.id, causationId: t.msg.causationId, correlationId: t.msg.correlationId,
      typeId: t.msg.typeId, payload: { ...t.msg.payload }, time: this.time,
    });
  }

  drainTransits(): Transit[] {
    if (this.pendingTransits.length === 0) return [];
    const out = this.pendingTransits;
    this.pendingTransits = [];
    return out;
  }

  // -- inspection -----------------------------------------------------------

  totals(): EngineTotals {
    return {
      published: this._published,
      born: this._born,
      consumed: this._consumed,
      deadLettered: this._deadLettered,
      discarded: this._discarded,
      rejected: this._rejected,
      inFlight: this.inFlight(),
      deduped: this._deduped,
      duplicates: this._duplicates,
    };
  }

  private inFlight(): number {
    let n = 0;
    for (const rt of this.channels.values()) n += rt.buffer.length + rt.dlq.length;
    return n;
  }

  channelDepth(channelId: string): number {
    return this.channels.get(channelId)?.buffer.length ?? 0;
  }

  channelDlqDepth(channelId: string): number {
    return this.channels.get(channelId)?.dlq.length ?? 0;
  }

  channelStats(channelId: string): ChannelStats {
    const rt = this.channels.get(channelId);
    if (!rt) return { depth: 0, dlqDepth: 0, enqueued: 0, consumed: 0, deadLettered: 0 };
    return {
      depth: rt.buffer.length,
      dlqDepth: rt.dlq.length,
      enqueued: rt.enqueued,
      consumed: rt.consumed,
      deadLettered: rt.deadLettered,
    };
  }

  alerts(): Alert[] {
    const out: Alert[] = [];
    const old = this.samples[0];

    for (const s of this.model.systems) {
      if (s.down) out.push({ level: 'red', nodeId: s.id, kind: 'down', message: `${s.name} is down` });
      for (const c of s.consumes) {
        const downDeps = (c.dependsOn ?? []).filter((id) => this.isDown(id));
        if (downDeps.length && !s.down) {
          const names = downDeps.map((id) => this.systemsById.get(id)?.name ?? id).join(', ');
          out.push({ level: 'red', nodeId: s.id, kind: 'dependency', message: `${s.name} failing: depends on ${names} (down)` });
        }
      }
      const myConsumers = this.consumers.filter((c) => c.systemId === s.id);
      const ooo = myConsumers.reduce((a, c) => a + c.outOfOrder, 0);
      if (ooo > 0) {
        const eg = myConsumers.find((c) => c.lastOooKey)?.lastOooKey;
        out.push({ level: ooo > 5 ? 'red' : 'amber', nodeId: s.id, kind: 'ordering', message: `${s.name}: ${ooo} updates applied out of order${eg ? ` (e.g. ${eg})` : ''}`, value: ooo });
      }
      const dups = myConsumers.reduce((a, c) => a + c.duplicates, 0);
      if (dups > 0) {
        out.push({ level: dups > 10 ? 'red' : 'amber', nodeId: s.id, kind: 'duplicate', message: `${s.name}: processed ${dups} duplicate deliveries (at-least-once)`, value: dups });
      }
    }

    for (const rt of this.channels.values()) {
      const id = rt.def.id;
      if (!isTopicResource(rt.def.resourceType)) {
        const depth = rt.buffer.length;
        const oldCh = old?.ch.get(id);
        const trend = oldCh ? depth - oldCh.depth : 0;
        if (depth > BACKLOG_AMBER) {
          const unbounded = trend > BACKLOG_GROWTH;
          const level: Alert['level'] = depth > BACKLOG_RED || unbounded ? 'red' : 'amber';
          out.push({ level, nodeId: id, kind: 'backlog', message: `${rt.def.name}: backlog ${depth}${unbounded ? ' growing unbounded' : ''}`, value: depth });
        }
        const drops = rt.rejected - (oldCh?.rejected ?? 0);
        if (drops > 0) out.push({ level: 'red', nodeId: id, kind: 'rejects', message: `${rt.def.name}: dropping messages — capacity (+${drops})`, value: drops });
      }
      if (rt.dlq.length > 0) {
        out.push({ level: rt.dlq.length > 10 ? 'red' : 'amber', nodeId: id, kind: 'dlq', message: `${rt.def.name} $DLQ: ${rt.dlq.length} dead-lettered`, value: rt.dlq.length });
      }
      if (rt.def.resourceType === 'apim' && rt.def.backend && this.isDown(rt.def.backend)) {
        const bn = this.systemsById.get(rt.def.backend)?.name ?? rt.def.backend;
        out.push({ level: 'red', nodeId: id, kind: 'dependency', message: `${rt.def.name}: backend ${bn} down — requests timing out` });
      }
    }

    return out;
  }

  nodeHealth(nodeId: string): 'red' | 'amber' | 'ok' {
    let level: 'red' | 'amber' | 'ok' = 'ok';
    for (const a of this.alerts()) {
      if (a.nodeId !== nodeId) continue;
      if (a.level === 'red') return 'red';
      level = 'amber';
    }
    return level;
  }

  systemStats(systemId: string): SystemStats {
    let published = 0;
    let consumed = 0;
    let outOfOrder = 0;
    for (const p of this.producers) if (p.systemId === systemId) published += p.published;
    for (const c of this.consumers) {
      if (c.systemId !== systemId) continue;
      consumed += c.consumed;
      outOfOrder += c.outOfOrder;
    }
    consumed += this.pushConsumed.get(systemId) ?? 0; // Event Grid pushes
    return { published, consumed, outOfOrder };
  }
}
