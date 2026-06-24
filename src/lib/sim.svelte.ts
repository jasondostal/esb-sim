/**
 * Reactive controller binding the engine to the UI (Svelte 5 runes).
 *
 * The engine holds live references to the model's binding/channel objects, so
 * editing a rate or a queue parameter tunes the RUNNING simulation instantly —
 * no rebuild. Structural edits (adding/removing nodes or connections) call
 * rebuild() to construct a fresh engine over the new topology.
 *
 * `frame` is bumped every tick; UI reads it to re-pull the engine's (non-
 * reactive) counters and depths.
 */
import { Engine, type Transit, type Alert } from './engine/engine';
import { northwindScenario } from './scenarios/northwind';
import { orderingScenario } from './scenarios/ordering';
import { azureAllScenario } from './scenarios/azure-all';
import { accountValidationScenario } from './scenarios/account-validation';
import { serialize, deserialize, lintModel } from './engine/persistence';
import {
  emptyModel,
  type AttributeValue,
  type BusModel,
  type ResourceType,
  type MessageIntent,
  type System,
  type Channel,
  type MessageType,
  type PayloadSpec,
} from './engine/model';

/** A short-lived animated dot travelling an edge (one per transit). */
export interface Pulse {
  key: number;
  edgeId: string;
  kind: Transit['kind'];
  correlationId: string;
  typeId: string;
  watched: boolean;
  t0: number; // performance.now() when spawned
}

/** How long one dot takes to traverse an edge (slow enough to read). */
export const PULSE_MS = 1200;
/**
 * Gap between consecutive hops when replaying a watched fire-one cascade.
 * Slightly less than PULSE_MS so dot N sets off just before dot N-1 lands —
 * reads as a flowing chain rather than a simultaneous burst of bullets.
 */
const HOP_GAP_MS = 950;
const MAX_PULSES = 160;
const MAX_TRACE = 300;

let idCounter = 0;
function uid(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter.toString(36)}-${Math.floor(performance.now()).toString(36)}`;
}

export interface Highlight {
  systems: Set<string>;
  channels: Set<string>;
  edges: Set<string>;
}

class Sim {
  model = $state<BusModel>(northwindScenario());
  engine = new Engine(this.model);

  playing = $state(false);
  speed = $state(1);
  frame = $state(0);
  /** Monotonic per-rAF-frame clock (performance.now); drives JS pulse animation. */
  clock = $state(0);

  selectedMessageTypeId = $state<string | null>(null);
  selectedNodeId = $state<string | null>(null);

  /** Live animated dots on edges, and the causal trace of a fired event. */
  pulses = $state<Pulse[]>([]);
  watchedCorrelationId = $state<string | null>(null);
  trace = $state<Transit[]>([]);
  /** nodeId -> ping counter; bumped when a (fired/watched) message lands, for a flash. */
  pinged = $state(new Map<string, number>());
  private pingSeq = 0;

  private raf = 0;
  private last = 0;
  /** During a fire-one inspection, a safety-cap timestamp (ms); normal exit is "settled". */
  private fireUntil: number | null = null;
  private fireStartedAt = 0;
  /** Watched hops awaiting staggered release, in causal (seq) order. */
  private hopQueue: { pulse: Omit<Pulse, 't0'>; toNodeId: string }[] = [];
  private nextHopAt = 0;
  /** Node pings scheduled to fire when a watched dot lands on its target. */
  private pendingPings: { at: number; id: string }[] = [];

  // -- sim loop -------------------------------------------------------------

  start() {
    const loop = (now: number) => {
      if (this.playing) {
        const dt = Math.min(0.1, (now - this.last) / 1000) * this.speed;
        if (dt > 0) {
          this.engine.tick(dt);
          this.frame++;
        }
        // fire-one inspection: auto-pause once the staggered cascade has fully
        // played out (queue drained + last dot landed), or at the safety cap.
        if (this.fireUntil !== null) {
          const settled =
            now > this.fireStartedAt + 400 &&
            this.hopQueue.length === 0 &&
            this.pulses.length === 0;
          if (settled || now >= this.fireUntil) {
            this.playing = false;
            this.fireUntil = null;
          }
        }
      }
      this.absorbTransits(now);
      // Advance the animation clock while dots are in flight (or about to be),
      // so FlowEdge re-lerps each dot's position every frame. Idle when empty.
      if (this.pulses.length || this.hopQueue.length) this.clock = now;
      this.last = now;
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private pingNode(id: string) {
    this.pinged.set(id, ++this.pingSeq);
  }

  /** Fire-one: inject the event, suppress background producers, run slow, auto-pause. */
  private startFireInspect(msgCorrelationId: string) {
    this.watchedCorrelationId = msgCorrelationId;
    this.trace = [];
    this.pulses = [];
    this.hopQueue = [];
    this.pendingPings = [];
    this.nextHopAt = 0;
    this.engine.producersPaused = true; // only the fired event flows
    this.speed = 1; // slow enough to inspect
    this.playing = true;
    const now = performance.now();
    this.last = now;
    this.fireStartedAt = now;
    this.fireUntil = now + 20000; // safety cap; normal exit is "settled"
    this.frame++;
  }

  stop() {
    cancelAnimationFrame(this.raf);
  }

  /** Drain new transits into animated pulses + the watched trace; cull old ones. */
  private absorbTransits(now: number) {
    const transits = this.engine.drainTransits();
    // During a fire-one inspection, watched hops are queued and released one at
    // a time (below) so the cascade reads as a chain instead of a single burst.
    const staggering = this.fireUntil !== null && !!this.watchedCorrelationId;
    if (transits.length) {
      const fresh: Pulse[] = [];
      for (const t of transits) {
        const watched = !!this.watchedCorrelationId && t.correlationId === this.watchedCorrelationId;
        if (watched && this.trace.length < MAX_TRACE) this.trace.push(t);
        // The root injection has no edge — ping its landing node right away.
        if (!t.edgeId) {
          if (t.kind === 'inject' || watched) this.pingNode(t.toNodeId);
          continue;
        }
        if (watched && staggering) {
          // The root hop (causationId === null) starts at the producing system —
          // flash it now as the cascade's origin before its dot sets off.
          if (t.causationId === null) this.pingNode(t.fromNodeId);
          this.hopQueue.push({
            pulse: {
              key: t.seq,
              edgeId: t.edgeId,
              kind: t.kind,
              correlationId: t.correlationId,
              typeId: t.typeId,
              watched: true,
            },
            toNodeId: t.toNodeId,
          });
          continue;
        }
        // Free-running animation: dot starts immediately, node pings on emit.
        if (watched) this.pingNode(t.toNodeId);
        fresh.push({
          key: t.seq,
          edgeId: t.edgeId,
          kind: t.kind,
          correlationId: t.correlationId,
          typeId: t.typeId,
          watched,
          t0: now,
        });
      }
      if (fresh.length) this.pulses = this.pulses.concat(fresh);
    }
    this.releaseHops(now);
    this.flushPings(now);
    this.cullPulses(now);
  }

  /** Release one queued hop per HOP_GAP_MS so a watched cascade plays edge-by-edge. */
  private releaseHops(now: number) {
    if (!this.hopQueue.length || now < this.nextHopAt) return;
    const hop = this.hopQueue.shift()!;
    this.pulses = this.pulses.concat({ ...hop.pulse, t0: now });
    this.nextHopAt = now + HOP_GAP_MS;
    // Flash the destination node when the dot actually arrives, not when it sets off.
    this.pendingPings.push({ at: now + PULSE_MS, id: hop.toNodeId });
  }

  private flushPings(now: number) {
    if (!this.pendingPings.length) return;
    let fired = false;
    for (const p of this.pendingPings) {
      if (now >= p.at) {
        this.pingNode(p.id);
        fired = true;
      }
    }
    if (fired) this.pendingPings = this.pendingPings.filter((p) => now < p.at);
  }

  private cullPulses(now: number) {
    let pulses = this.pulses.filter((p) => now - p.t0 < PULSE_MS);
    if (pulses.length > MAX_PULSES) pulses = pulses.slice(pulses.length - MAX_PULSES);
    if (pulses !== this.pulses) this.pulses = pulses;
  }

  togglePlay() {
    this.playing = !this.playing;
    this.last = performance.now();
    if (this.playing) {
      // a manual Play resumes the full simulation (background producers back on)
      this.engine.producersPaused = false;
      this.fireUntil = null;
      // drop any half-played staggered cascade — free-run animates immediately
      this.hopQueue = [];
      this.pendingPings = [];
      this.nextHopAt = 0;
    }
  }

  /** Advance a fixed slice while paused. */
  step(seconds = 0.25) {
    this.engine.tick(seconds);
    this.absorbTransits(performance.now());
    this.frame++;
  }

  reset() {
    this.engine.reset(); // also clears producersPaused
    this.pulses = [];
    this.trace = [];
    this.pinged.clear();
    this.fireUntil = null;
    this.hopQueue = [];
    this.pendingPings = [];
    this.nextHopAt = 0;
    this.frame++;
  }

  /**
   * Inject one message as a new chain root and watch it cascade. Sets the
   * watched correlation (so its pulses glow and its trace is captured) and
   * starts playback so the cascade animates.
   */
  fire(channelId: string, typeId: string, payload?: Record<string, AttributeValue>, opts?: { poison?: boolean }) {
    const msg = this.engine.fireEvent(channelId, typeId, payload, opts);
    this.startFireInspect(msg.correlationId);
  }

  /** Fire one of a producer's messages using its configured payload spec. */
  fireProducer(
    channelId: string,
    typeId: string,
    spec?: PayloadSpec,
    origin?: { systemId: string; bindingId: string },
  ) {
    const msg = this.engine.fireEvent(channelId, typeId, undefined, undefined, spec, origin);
    this.startFireInspect(msg.correlationId);
  }

  clearTrace() {
    this.watchedCorrelationId = null;
    this.trace = [];
    this.engine.producersPaused = false; // back to the full simulation
    this.fireUntil = null;
    this.hopQueue = [];
    this.pendingPings = [];
    this.nextHopAt = 0;
  }

  /** Advisory ESB warnings (command-on-topic, event-on-queue). */
  lint = $derived.by(() => lintModel(this.model));

  /** Live fault detection — recomputed each tick. */
  alerts = $derived.by<Alert[]>(() => {
    this.frame;
    return this.engine.alerts();
  });

  /** Worst alert level per node id, for health colouring. */
  healthByNode = $derived.by(() => {
    const m = new Map<string, 'red' | 'amber'>();
    for (const a of this.alerts) {
      if (a.level === 'red') m.set(a.nodeId, 'red');
      else if (m.get(a.nodeId) !== 'red') m.set(a.nodeId, 'amber');
    }
    return m;
  });

  /** Inject/clear an outage on a system (read live by the engine). */
  toggleDown(systemId: string) {
    const s = this.model.systems.find((x) => x.id === systemId);
    if (s) s.down = !s.down;
  }

  setSeed(seed: number) {
    this.model.seed = seed;
    this.rebuild();
  }

  /** Rebuild the engine over the current topology (after structural edits). */
  rebuild() {
    this.engine = new Engine(this.model);
    this.pulses = [];
    this.trace = [];
    this.watchedCorrelationId = null;
    this.pinged.clear();
    this.fireUntil = null;
    this.frame++;
  }

  // -- selection / highlight ------------------------------------------------

  selectMessageType(id: string | null) {
    this.selectedMessageTypeId = this.selectedMessageTypeId === id ? null : id;
  }

  selectNode(id: string | null) {
    this.selectedNodeId = id;
  }

  /** Nodes & edges on the path of the selected message type (null = none). */
  highlight = $derived.by<Highlight | null>(() => {
    const mt = this.selectedMessageTypeId;
    if (!mt) return null;
    const systems = new Set<string>();
    const channels = new Set<string>();
    const edges = new Set<string>();
    for (const s of this.model.systems) {
      for (const p of s.produces) {
        if (p.messageTypeId !== mt) continue;
        systems.add(s.id);
        channels.add(p.channelId);
        edges.add(`e:prod:${p.id}`);
      }
      // a reaction that EMITS this type is also a source of it
      for (const r of s.reactions ?? []) {
        if (r.emitMessageTypeId !== mt) continue;
        systems.add(s.id);
        channels.add(r.emitChannelId);
        edges.add(`e:react:${r.id}`);
      }
    }
    // every consumer of a highlighted channel is on the path
    for (const s of this.model.systems) {
      for (const c of s.consumes) {
        if (channels.has(c.channelId)) {
          systems.add(s.id);
          edges.add(`e:cons:${c.id}`);
        }
      }
    }
    return { systems, channels, edges };
  });

  // -- structural edits -----------------------------------------------------

  addSystem(kind = 'system', position = { x: 120, y: 120 }): System {
    const s: System = {
      id: uid('sys'),
      name: `New ${kind}`,
      kind,
      produces: [],
      consumes: [],
      position,
    };
    this.model.systems.push(s);
    this.rebuild();
    return s;
  }

  addResource(resourceType: ResourceType, position = { x: 360, y: 120 }): Channel {
    const c: Channel = {
      id: uid('res'),
      name: `new-${resourceType}`,
      resourceType,
      capacity: 0,
      maxDeliveryCount: resourceType.endsWith('topic') ? 0 : 5,
      position,
    };
    if (resourceType === 'sb-subscription' || resourceType === 'eg-subscription') c.filter = { kind: 'all' };
    if (resourceType === 'apim') c.requestRate = 5;
    this.model.channels.push(c);
    this.rebuild();
    return c;
  }

  /** Add a subscription under a topic (the topic's id). */
  addSubscription(parentId: string, position = { x: 600, y: 120 }): Channel {
    const c: Channel = {
      id: uid('sub'),
      name: 'new-sub',
      resourceType: 'sb-subscription',
      parentId,
      filter: { kind: 'all' },
      capacity: 0,
      maxDeliveryCount: 5,
      position,
    };
    this.model.channels.push(c);
    this.rebuild();
    return c;
  }

  /** Add a consumer group under an Event Hub. */
  addConsumerGroup(parentId: string, position = { x: 600, y: 120 }): Channel {
    const c: Channel = {
      id: uid('cg'),
      name: 'new-group',
      resourceType: 'event-hub-consumer-group',
      parentId,
      capacity: 0,
      maxDeliveryCount: 0,
      position,
    };
    this.model.channels.push(c);
    this.rebuild();
    return c;
  }

  addMessageType(entity: string, action: string, intent: MessageIntent = 'event'): MessageType {
    const mt: MessageType = { id: uid('mt'), entity, action, intent, attributes: {} };
    this.model.messageTypes.push(mt);
    return mt;
  }

  /**
   * Create a connection from a canvas drag. Inferred from what's joined:
   * System→queue/topic = producer; queue/subscription→System = consumer;
   * topic→System creates a new subscription on the topic + a consumer reading
   * it. Invalid drags are ignored.
   */
  connect(sourceId: string | null, targetId: string | null) {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const srcSys = this.model.systems.find((s) => s.id === sourceId);
    const tgtSys = this.model.systems.find((s) => s.id === targetId);
    const srcCh = this.model.channels.find((c) => c.id === sourceId);
    const tgtCh = this.model.channels.find((c) => c.id === targetId);

    if (srcSys && tgtCh) {
      const mt = this.model.messageTypes[0];
      if (!mt) return; // need a message type to produce
      srcSys.produces.push({ id: uid('pb'), messageTypeId: mt.id, channelId: tgtCh.id, ratePerSec: 1 });
      this.selectNode(srcSys.id);
    } else if (srcCh && tgtSys) {
      let readId = srcCh.id;
      if (srcCh.resourceType === 'sb-topic') {
        // subscribe: spin up a new subscription on the topic and read it
        const pos = { x: (srcCh.position?.x ?? 300) + 220, y: srcCh.position?.y ?? 120 };
        const subRes: Channel = { id: uid('sub'), name: `to-${tgtSys.name}`, resourceType: 'sb-subscription', parentId: srcCh.id, filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 5, position: pos };
        this.model.channels.push(subRes);
        readId = subRes.id;
      }
      tgtSys.consumes.push({ id: uid('cb'), channelId: readId, ratePerSec: 1, failureRate: 0 });
      this.selectNode(tgtSys.id);
    } else {
      return; // invalid (e.g. system→system)
    }
    this.rebuild();
  }

  removeNode(id: string) {
    this.model.systems = this.model.systems.filter((s) => s.id !== id);
    // removing a topic also removes its subscriptions
    this.model.channels = this.model.channels.filter((c) => c.id !== id && c.parentId !== id);
    // drop bindings/reactions that referenced a removed resource
    for (const s of this.model.systems) {
      s.produces = s.produces.filter((p) => this.channelExists(p.channelId));
      s.consumes = s.consumes.filter((c) => this.channelExists(c.channelId));
      if (s.reactions) s.reactions = s.reactions.filter((r) => this.channelExists(r.whenChannelId) && this.channelExists(r.emitChannelId));
    }
    if (this.selectedNodeId === id) this.selectedNodeId = null;
    this.rebuild();
  }

  private channelExists(id: string) {
    return this.model.channels.some((c) => c.id === id);
  }

  /** Pull live node positions (from canvas dragging) back into the model. */
  syncPositions(positions: Record<string, { x: number; y: number }>) {
    for (const s of this.model.systems) if (positions[s.id]) s.position = positions[s.id];
    for (const c of this.model.channels) if (positions[c.id]) c.position = positions[c.id];
  }

  // -- persistence ----------------------------------------------------------

  toJSON(): string {
    return serialize(this.model);
  }

  loadJSON(json: string) {
    this.model = deserialize(json);
    this.selectedMessageTypeId = null;
    this.selectedNodeId = null;
    this.rebuild();
  }

  loadScenario() {
    this.model = northwindScenario();
    this.rebuild();
  }

  loadOrdering() {
    this.model = orderingScenario();
    this.rebuild();
  }

  loadAzureAll() {
    this.model = azureAllScenario();
    this.rebuild();
  }

  loadAccountValidation() {
    this.model = accountValidationScenario();
    this.rebuild();
  }

  clearModel() {
    this.model = emptyModel('Untitled bus');
    this.rebuild();
  }

  // -- named scenarios (localStorage) ---------------------------------------

  private SCEN_KEY = 'esb-sim:scenarios:v1';
  scenariosVersion = $state(0);

  savedScenarios = $derived.by<string[]>(() => {
    this.scenariosVersion;
    return this.readStore() ? Object.keys(this.readStore()).sort() : [];
  });

  private readStore(): Record<string, string> {
    try {
      return JSON.parse(localStorage.getItem(this.SCEN_KEY) ?? '{}');
    } catch {
      return {};
    }
  }

  saveNamed(name: string) {
    const n = name.trim();
    if (!n) return;
    const store = this.readStore();
    store[n] = this.toJSON();
    localStorage.setItem(this.SCEN_KEY, JSON.stringify(store));
    this.scenariosVersion++;
  }

  loadNamed(name: string) {
    const json = this.readStore()[name];
    if (json) this.loadJSON(json);
  }

  deleteNamed(name: string) {
    const store = this.readStore();
    delete store[name];
    localStorage.setItem(this.SCEN_KEY, JSON.stringify(store));
    this.scenariosVersion++;
  }

  newId = uid;
}

export const sim = new Sim();

// This module owns a singleton with a running rAF loop started once in App's
// onMount. A partial HMR swap would create a fresh, un-started instance and the
// canvas would silently stop animating — so force a full page reload instead.
if (import.meta.hot) import.meta.hot.decline();
