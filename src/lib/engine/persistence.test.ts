import { describe, it, expect } from 'vitest';
import { serialize, deserialize, validateModel } from './persistence';
import { emptyModel, type BusModel } from './model';

function valid(): BusModel {
  return {
    version: 2,
    name: 'CU bus',
    seed: 1,
    messageTypes: [{ id: 'mt1', entity: 'account', action: 'created', intent: 'event', attributes: { id: 'string' } }],
    channels: [
      { id: 't1', name: 'acct-topic', resourceType: 'sb-topic', capacity: 0, maxDeliveryCount: 0 },
      { id: 'sub1', name: 'core-sub', resourceType: 'sb-subscription', parentId: 't1', filter: { kind: 'all' }, capacity: 0, maxDeliveryCount: 3 },
    ],
    buses: [],
    systems: [
      {
        id: 's1',
        name: 'DAO',
        kind: 'dao',
        produces: [{ id: 'p1', messageTypeId: 'mt1', channelId: 't1', ratePerSec: 2 }],
        consumes: [],
      },
      {
        id: 's2',
        name: 'Core',
        kind: 'core-banking',
        produces: [],
        consumes: [{ id: 'c1', channelId: 'sub1', ratePerSec: 5, failureRate: 0 }],
      },
    ],
  };
}

describe('persistence — round trip', () => {
  it('serializes and deserializes losslessly', () => {
    const m = valid();
    const restored = deserialize(serialize(m));
    expect(restored).toEqual(m);
  });

  it('serializes to human/LLM-readable indented JSON', () => {
    const json = serialize(emptyModel('x'));
    expect(json).toContain('\n'); // pretty-printed, not a single line
    expect(JSON.parse(json).name).toBe('x');
  });
});

describe('persistence — validation', () => {
  it('accepts a valid model', () => {
    expect(validateModel(valid())).toEqual([]);
  });

  it('flags a producer referencing an unknown message type', () => {
    const m = valid();
    m.systems[0].produces[0].messageTypeId = 'ghost';
    expect(validateModel(m).join()).toMatch(/message type.*ghost/i);
  });

  it('flags a binding referencing an unknown channel', () => {
    const m = valid();
    m.systems[1].consumes[0].channelId = 'nope';
    expect(validateModel(m).join()).toMatch(/channel.*nope/i);
  });

  it('flags a subscription whose parent is not a topic', () => {
    const m = valid();
    m.channels[1].parentId = 'sub1'; // points at itself, not a topic
    expect(validateModel(m).join()).toMatch(/subscription/i);
  });

  it('flags duplicate ids', () => {
    const m = valid();
    m.channels[1].id = 't1'; // collide with the topic
    expect(validateModel(m).join()).toMatch(/duplicate/i);
  });

  it('flags negative rates and out-of-range failure rates', () => {
    const m = valid();
    m.systems[0].produces[0].ratePerSec = -1;
    m.systems[1].consumes[0].failureRate = 2;
    const problems = validateModel(m).join();
    expect(problems).toMatch(/rate/i);
    expect(problems).toMatch(/failure/i);
  });

  it('deserialize throws on an invalid model', () => {
    const m = valid();
    m.systems[0].produces[0].channelId = 'missing';
    expect(() => deserialize(serialize(m))).toThrow(/channel/i);
  });

  it('deserialize throws on malformed JSON', () => {
    expect(() => deserialize('{not json')).toThrow();
  });
});
