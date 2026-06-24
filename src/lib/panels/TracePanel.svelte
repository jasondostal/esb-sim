<script lang="ts">
  import { untrack } from 'svelte';
  import { sim } from '../sim.svelte';
  import { messageTypeLabel, resourceTypeLabel, type AttributeValue } from '../engine/model';

  // --- fire control state ---
  let typeId = $state<string>('');
  let channelId = $state<string>('');
  let values = $state<Record<string, string>>({});
  let poison = $state(false);
  let fired = $state(0); // bumped on each fire to retrigger the flash animation

  const selectedType = $derived(
    sim.model.messageTypes.find((m) => m.id === typeId) ?? sim.model.messageTypes[0],
  );

  // channels this type is emitted to (producers + reactions), else any non-DLQ
  const targetChannels = $derived.by(() => {
    if (!selectedType) return [];
    const ids = new Set<string>();
    for (const s of sim.model.systems) {
      for (const p of s.produces) if (p.messageTypeId === selectedType.id) ids.add(p.channelId);
      for (const r of s.reactions ?? []) if (r.emitMessageTypeId === selectedType.id) ids.add(r.emitChannelId);
    }
    const publishable = (rt: string) => rt === 'sb-queue' || rt === 'sb-topic' || rt === 'storage-queue' || rt === 'eg-topic' || rt === 'event-hub';
    const matched = sim.model.channels.filter((c) => ids.has(c.id) && publishable(c.resourceType));
    return matched.length ? matched : sim.model.channels.filter((c) => publishable(c.resourceType));
  });

  // keep typeId/channelId/value fields in sync with selection
  $effect(() => {
    if (!typeId && sim.selectedMessageTypeId) typeId = sim.selectedMessageTypeId;
    if (!typeId && sim.model.messageTypes[0]) typeId = sim.model.messageTypes[0].id;
  });
  $effect(() => {
    const chs = targetChannels;
    if (chs.length && !chs.some((c) => c.id === channelId)) channelId = chs[0].id;
  });
  // Rebuild the value fields when the type (or its attributes) changes, but
  // preserve any values the user already typed. Read/write of `values` is
  // untracked so this effect doesn't depend on its own writes.
  $effect(() => {
    const t = selectedType;
    if (!t) return;
    const id = t.id;
    const entries = Object.entries(t.attributes);
    void id;
    untrack(() => {
      const next: Record<string, string> = {};
      for (const [attr, at] of entries) next[attr] = values[attr] ?? sample(attr, at);
      values = next;
    });
  });

  function sample(attr: string, t: string): string {
    if (t === 'number') return '1';
    if (t === 'boolean') return 'true';
    if (t === 'date') return '2026-06-22';
    return `${attr}-demo`;
  }

  function coerce(v: string, t: string): AttributeValue {
    if (t === 'number') return Number(v) || 0;
    if (t === 'boolean') return v === 'true';
    return v;
  }

  function fire() {
    if (!selectedType || !channelId) return;
    const payload: Record<string, AttributeValue> = {};
    for (const [attr, t] of Object.entries(selectedType.attributes)) {
      payload[attr] = coerce(values[attr] ?? '', t);
    }
    sim.fire(channelId, selectedType.id, payload, { poison });
    fired++;
  }

  // --- trace rendering: depth by causation, in causal order ---
  const nodeName = (id: string) =>
    sim.model.systems.find((s) => s.id === id)?.name ??
    sim.model.channels.find((c) => c.id === id)?.name ??
    id;
  const typeLabel = (id: string) => {
    const mt = sim.model.messageTypes.find((m) => m.id === id);
    return mt ? messageTypeLabel(mt) : id;
  };

  const depths = $derived.by(() => {
    const d = new Map<string, number>();
    for (const t of sim.trace) {
      if (!d.has(t.messageId))
        d.set(t.messageId, t.causationId != null ? (d.get(t.causationId) ?? 0) + 1 : 0);
    }
    return d;
  });

  const kindGlyph: Record<string, string> = { inject: '⚡', deliver: '▼', react: '↻', produce: '▲' };

  function payloadStr(p: Record<string, AttributeValue>): string {
    return Object.entries(p)
      .map(([k, v]) => `${k}=${v}`)
      .join('  ');
  }
</script>

<div class="trace-panel">
  <div class="sec-title">
    Fire &amp; trace
    {#if sim.watchedCorrelationId}<button class="mini" onclick={() => sim.clearTrace()}>clear</button>{/if}
  </div>
  <div class="hint faint tip">Select a producer → <b>⚡ Fire one</b> in its panel. Or fire a custom event:</div>

  <details class="custom-fire">
    <summary>⚡ Fire a custom event</summary>
  <div class="fire-form">
    <label
      >Event
      <select bind:value={typeId}>
        {#each sim.model.messageTypes as mt (mt.id)}
          <option value={mt.id}>{messageTypeLabel(mt)} · {mt.intent}</option>
        {/each}
      </select>
    </label>
    <label
      >Into channel
      <select bind:value={channelId}>
        {#each targetChannels as c (c.id)}
          <option value={c.id}>{c.name} ({resourceTypeLabel(c.resourceType)})</option>
        {/each}
      </select>
    </label>

    {#if selectedType && Object.keys(selectedType.attributes).length}
      <div class="vals">
        {#each Object.entries(selectedType.attributes) as [attr, t] (attr)}
          <label class="val"
            ><span class="vk mono">{attr}<span class="faint">:{t}</span></span>
            <input bind:value={values[attr]} />
          </label>
        {/each}
      </div>
    {/if}

    <label class="poison-row">
      <input type="checkbox" bind:checked={poison} />
      <span class:bad={poison}>☠ fire as poison (bad record — always fails → DLQ)</span>
    </label>
    {#key fired}
      <button class="primary fire-btn" class:flash={fired > 0} onclick={fire}>⚡ Fire &amp; watch cascade</button>
    {/key}
    {#if fired > 0}<div class="fired-note">⚡ fired — watch the gold dots cascade</div>{/if}
  </div>
  </details>

  <div class="sec-title trace-head">Causal trace</div>
  {#if !sim.watchedCorrelationId}
    <div class="hint faint">Fire an event to watch it cascade through the bus and trace its values at every hop.</div>
  {:else if sim.trace.length === 0}
    <div class="hint faint">Waiting for the cascade… (make sure it's playing)</div>
  {:else}
    <div class="corr mono faint">corr: {sim.watchedCorrelationId}</div>
    <ul class="trace">
      {#each sim.trace as t (t.seq)}
        <li class="hop k-{t.kind}" style={`margin-left:${(depths.get(t.messageId) ?? 0) * 12}px`}>
          <div class="hop-head">
            <span class="g">{kindGlyph[t.kind]}</span>
            <span class="tl mono">{typeLabel(t.typeId)}</span>
            <span class="route faint">
              {t.kind === 'inject' ? '→ ' + nodeName(t.toNodeId) : nodeName(t.fromNodeId) + ' → ' + nodeName(t.toNodeId)}
            </span>
          </div>
          <div class="pl mono faint">{payloadStr(t.payload)}</div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .trace-panel { padding: 11px 12px; border-top: 1px solid var(--border); overflow-y: auto; }
  .sec-title {
    font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-dim);
    margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center;
  }
  .trace-head { margin-top: 14px; }
  .tip { font-size: 10.5px; line-height: 1.5; margin-bottom: 8px; }
  .tip b { color: var(--warn); }
  .custom-fire { margin-bottom: 4px; }
  .custom-fire summary { font-size: 11px; color: var(--text-dim); cursor: pointer; padding: 4px 0; }
  .custom-fire[open] summary { color: var(--text); margin-bottom: 6px; }
  .mini { font-size: 10px; padding: 1px 6px; text-transform: none; letter-spacing: 0; }
  .fire-form { display: flex; flex-direction: column; gap: 7px; }
  label { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--text-dim); }
  .vals { display: flex; flex-direction: column; gap: 5px; padding: 7px; background: var(--bg-0); border: 1px solid var(--border); border-radius: var(--radius-sm); }
  .val { display: grid; grid-template-columns: 1fr 1.2fr; gap: 6px; align-items: center; }
  .vk { font-size: 11px; color: var(--text); }
  .poison-row { flex-direction: row; align-items: center; gap: 6px; font-size: 11px; cursor: pointer; }
  .poison-row .bad { color: var(--danger); }
  .fire-btn { margin-top: 3px; transition: transform 0.06s; }
  .fire-btn:active { transform: scale(0.97); }
  .fire-btn.flash { animation: fireflash 0.5s ease; }
  @keyframes fireflash {
    0% { box-shadow: 0 0 0 0 var(--warn); background: var(--warn); color: var(--bg-0); }
    100% { box-shadow: 0 0 0 14px oklch(80% 0.16 85 / 0); }
  }
  .fired-note { font-size: 10.5px; color: var(--warn); margin-top: 4px; }
  .hint { font-size: 11px; line-height: 1.5; }
  .corr { font-size: 10px; margin-bottom: 6px; word-break: break-all; }
  .trace { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
  .hop {
    padding: 5px 7px; background: var(--bg-2); border-left: 2px solid var(--border-strong);
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  }
  .hop.k-inject { border-left-color: var(--accent); }
  .hop.k-deliver { border-left-color: var(--consume); }
  .hop.k-react { border-left-color: var(--topic); }
  .hop-head { display: flex; align-items: baseline; gap: 6px; }
  .g { font-size: 11px; }
  .tl { font-size: 12px; color: var(--text); }
  .route { font-size: 10.5px; margin-left: auto; }
  .pl { font-size: 10px; margin-top: 2px; word-break: break-word; }
</style>
