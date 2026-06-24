/**
 * Load/save the bus model as JSON, with structural validation.
 *
 * The model is plain data, so persistence is mostly JSON — the real work is
 * validation: catching dangling references and out-of-range values before the
 * engine runs (or before a hand/LLM-edited file is trusted). validateModel
 * returns a list of human-readable problems; an empty list means it's sound.
 */
import { CURRENT_MODEL_VERSION, type BusModel } from './model';

/** Pretty-printed so a human or an LLM can read and edit the file directly. */
export function serialize(model: BusModel): string {
  return JSON.stringify(model, null, 2);
}

/** Parse + validate. Throws with a clear message if the model is unsound. */
export function deserialize(json: string): BusModel {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error(`Invalid JSON: ${(e as Error).message}`);
  }
  const model = parsed as BusModel;
  const problems = validateModel(model);
  if (problems.length > 0) {
    throw new Error(`Invalid bus model:\n  - ${problems.join('\n  - ')}`);
  }
  return model;
}

/** Returns a list of problems; empty means the model is structurally sound. */
export function validateModel(model: BusModel): string[] {
  const problems: string[] = [];

  if (!model || typeof model !== 'object') return ['model is not an object'];
  if (typeof model.version !== 'number') problems.push('missing version');
  else if (model.version > CURRENT_MODEL_VERSION)
    problems.push(`model version ${model.version} is newer than supported (${CURRENT_MODEL_VERSION})`);

  const messageTypes = model.messageTypes ?? [];
  const channels = model.channels ?? [];
  const systems = model.systems ?? [];

  // --- unique ids across all collections ---
  const seen = new Set<string>();
  const note = (id: string, where: string) => {
    if (seen.has(id)) problems.push(`duplicate id "${id}" (${where})`);
    seen.add(id);
  };
  messageTypes.forEach((mt) => note(mt.id, 'message type'));
  channels.forEach((c) => note(c.id, 'channel'));
  systems.forEach((s) => {
    note(s.id, 'system');
    s.produces?.forEach((p) => note(p.id, `producer on ${s.name}`));
    s.consumes?.forEach((c) => note(c.id, `consumer on ${s.name}`));
  });

  // --- reference lookups ---
  const mtIds = new Set(messageTypes.map((m) => m.id));
  const chById = new Map(channels.map((c) => [c.id, c]));

  // --- resources: subscription parents, ranges ---
  const resourceTypes = new Set([
    'sb-queue', 'sb-topic', 'sb-subscription', 'storage-queue',
    'eg-topic', 'eg-subscription', 'event-hub', 'event-hub-consumer-group', 'apim',
  ]);
  for (const c of channels) {
    if (!resourceTypes.has(c.resourceType))
      problems.push(`resource "${c.name}" has invalid resourceType "${c.resourceType}"`);
    if (c.resourceType === 'sb-subscription' || c.resourceType === 'eg-subscription') {
      if (!c.parentId) problems.push(`subscription "${c.name}" has no parent topic`);
      else {
        const parent = chById.get(c.parentId);
        if (!parent) problems.push(`subscription "${c.name}" references unknown parent "${c.parentId}"`);
        else if (parent.resourceType !== 'sb-topic' && parent.resourceType !== 'eg-topic')
          problems.push(`subscription "${c.name}" parent "${parent.name}" is not a topic`);
      }
    }
    if (c.autoForwardTo !== undefined && !chById.has(c.autoForwardTo))
      problems.push(`resource "${c.name}" auto-forwards to unknown resource "${c.autoForwardTo}"`);
    if (c.capacity < 0) problems.push(`resource "${c.name}" has negative capacity`);
    if (c.maxDeliveryCount < 0) problems.push(`resource "${c.name}" has negative maxDeliveryCount`);
  }

  // --- message types: intent ---
  const intents = new Set(['event', 'command', 'document']);
  for (const mt of messageTypes) {
    if (!intents.has(mt.intent))
      problems.push(`message type "${mt.entity}.${mt.action}" has invalid intent "${mt.intent}"`);
  }

  // --- systems: binding references and ranges ---
  for (const s of systems) {
    for (const p of s.produces ?? []) {
      if (!mtIds.has(p.messageTypeId))
        problems.push(`${s.name}: producer references unknown message type "${p.messageTypeId}"`);
      if (!chById.has(p.channelId))
        problems.push(`${s.name}: producer references unknown channel "${p.channelId}"`);
      if (p.ratePerSec < 0) problems.push(`${s.name}: producer has negative rate`);
    }
    for (const c of s.consumes ?? []) {
      if (!chById.has(c.channelId))
        problems.push(`${s.name}: consumer references unknown channel "${c.channelId}"`);
      if (c.ratePerSec < 0) problems.push(`${s.name}: consumer has negative rate`);
      if (c.failureRate < 0 || c.failureRate > 1)
        problems.push(`${s.name}: consumer failureRate ${c.failureRate} is outside 0..1`);
    }
    for (const r of s.reactions ?? []) {
      if (!chById.has(r.whenChannelId))
        problems.push(`${s.name}: reaction listens on unknown channel "${r.whenChannelId}"`);
      if (!chById.has(r.emitChannelId))
        problems.push(`${s.name}: reaction emits to unknown channel "${r.emitChannelId}"`);
      if (!mtIds.has(r.emitMessageTypeId))
        problems.push(`${s.name}: reaction emits unknown message type "${r.emitMessageTypeId}"`);
      if (r.whenMessageTypeId && !mtIds.has(r.whenMessageTypeId))
        problems.push(`${s.name}: reaction filters on unknown message type "${r.whenMessageTypeId}"`);
    }
  }

  return problems;
}

/**
 * Advisory warnings (NOT structural errors — don't block load). Flags ESB
 * anti-patterns like an event on a queue or a command broadcast on a topic.
 */
export function lintModel(model: BusModel): string[] {
  const warnings: string[] = [];
  const typeById = new Map((model.messageTypes ?? []).map((m) => [m.id, m]));
  const chById = new Map((model.channels ?? []).map((c) => [c.id, c]));

  const isTopic = (rt: string) => rt === 'sb-topic' || rt === 'eg-topic';
  const isQueue = (rt: string) => rt === 'sb-queue' || rt === 'storage-queue';

  const checkPlacement = (typeId: string, channelId: string, where: string) => {
    const mt = typeById.get(typeId);
    const ch = chById.get(channelId);
    if (!mt || !ch) return;
    if (mt.intent === 'command' && isTopic(ch.resourceType))
      warnings.push(`${where}: command "${mt.entity}.${mt.action}" is broadcast on a topic — commands go to one owner (a queue)`);
    if (mt.intent === 'event' && isQueue(ch.resourceType))
      warnings.push(`${where}: event "${mt.entity}.${mt.action}" is on a queue — events usually fan out on a topic`);
  };

  for (const c of model.channels ?? []) {
    if (c.autoForwardTo) {
      const target = chById.get(c.autoForwardTo);
      if (target && isTopic(target.resourceType))
        warnings.push(`${c.name}: auto-forwards to a topic — forward to a queue or subscription instead`);
    }
  }

  for (const s of model.systems ?? []) {
    for (const p of s.produces ?? []) checkPlacement(p.messageTypeId, p.channelId, s.name);
    for (const r of s.reactions ?? []) checkPlacement(r.emitMessageTypeId, r.emitChannelId, s.name);
    // a consumer should read a readable resource, not a topic
    for (const c of s.consumes ?? []) {
      const ch = chById.get(c.channelId);
      if (ch && isTopic(ch.resourceType))
        warnings.push(`${s.name}: consumes the topic "${ch.name}" directly — read one of its subscriptions instead`);
    }
  }
  return warnings;
}
