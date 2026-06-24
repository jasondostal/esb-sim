<script lang="ts">
  import { sim } from '../sim.svelte';
  import { messageTypeLabel, isTopicResource, isChildResource, isReadable, type ResourceType } from '../engine/model';
  import PayloadEditor from './PayloadEditor.svelte';

  const system = $derived(sim.model.systems.find((s) => s.id === sim.selectedNodeId));
  const channel = $derived(sim.model.channels.find((c) => c.id === sim.selectedNodeId));
  const rt = $derived(channel?.resourceType);
  const isSubscription = $derived(rt === 'sb-subscription' || rt === 'eg-subscription');
  const isChild = $derived(!!rt && isChildResource(rt));
  const isTopic = $derived(rt === 'sb-topic' || rt === 'eg-topic');
  const isHub = $derived(rt === 'event-hub');
  const isEgSub = $derived(rt === 'eg-subscription');
  const isCG = $derived(rt === 'event-hub-consumer-group');
  const showAdvanced = $derived(rt === 'sb-queue' || rt === 'sb-subscription' || rt === 'storage-queue');
  // valid parents for a child: hubs for consumer-groups, topics for subscriptions
  const parents = $derived(
    sim.model.channels.filter((c) => (isCG ? c.resourceType === 'event-hub' : c.resourceType === 'sb-topic' || c.resourceType === 'eg-topic')),
  );
  const endpoints = $derived([
    ...sim.model.systems.map((s) => ({ id: s.id, name: s.name })),
    ...sim.model.channels.filter((c) => c.resourceType !== 'sb-topic' && c.resourceType !== 'eg-topic' && c.resourceType !== 'eg-subscription').map((c) => ({ id: c.id, name: c.name })),
  ]);

  const typeById = (id: string) => sim.model.messageTypes.find((m) => m.id === id);
  const otherSystems = (selfId: string) => sim.model.systems.filter((s) => s.id !== selfId);
  /** A channel label that disambiguates subscriptions by their parent topic. */
  function channelLabel(id: string): string {
    const c = sim.model.channels.find((x) => x.id === id);
    if (!c) return id;
    if (c.parentId) {
      const parent = sim.model.channels.find((x) => x.id === c.parentId);
      return `${c.name} ◂ ${parent?.name ?? '?'}`;
    }
    return c.name;
  }
  const allAttrNames = $derived(
    [...new Set(sim.model.messageTypes.flatMap((m) => Object.keys(m.attributes)))].sort(),
  );

  const forwardTargets = (selfId: string) =>
    sim.model.channels.filter((c) => c.id !== selfId && c.resourceType !== 'sb-topic' && c.resourceType !== 'eg-topic');

  let newPropAttr = $state('');
  let newPropVal = $state('');
  function addFilterProp() {
    if (!channel || channel.filter?.kind !== 'correlation' || !newPropAttr) return;
    (channel.filter.properties ??= {})[newPropAttr] = newPropVal;
    newPropAttr = '';
    newPropVal = '';
  }

  function toggleDep(c: { dependsOn?: string[] }, id: string) {
    const deps = (c.dependsOn ??= []);
    const i = deps.indexOf(id);
    if (i >= 0) deps.splice(i, 1);
    else deps.push(id);
  }

  function addReaction() {
    if (!system) return;
    const whenCh = system.consumes[0]?.channelId ?? sim.model.channels[0]?.id;
    const emitCh = sim.model.channels.find((c) => c.resourceType === 'sb-topic')?.id ?? sim.model.channels[0]?.id;
    const emitType = sim.model.messageTypes[0]?.id;
    if (!whenCh || !emitCh || !emitType) return;
    (system.reactions ??= []).push({
      id: sim.newId('rx'),
      whenChannelId: whenCh,
      emitMessageTypeId: emitType,
      emitChannelId: emitCh,
    });
    sim.rebuild();
  }
</script>

<div class="inspector">
  {#if !system && !channel}
    <div class="empty faint">
      Select a node to edit it.<br />Select a message type (left) to trace its path.<br /><br />
      <span class="tip">Tip: drag from a node's right edge to another node to connect them.</span>
    </div>
  {/if}

  {#if system}
    <div class="sec-title">System</div>
    <label>Name <input bind:value={system.name} /></label>
    <label>Kind <input bind:value={system.kind} /></label>
    <button class="status-btn" class:down={system.down} onclick={() => { system.down = !system.down; }}>
      {system.down ? '○ Down — bring online' : '● Online — take down (inject outage)'}
    </button>

    <div class="sub-title produce">Produces</div>
    {#each system.produces as p (p.id)}
      <div class="binding">
        <div class="brow">
          <span class="blabel faint">sends</span>
          <select
            value={p.messageTypeId}
            onchange={(e) => { p.messageTypeId = (e.target as HTMLSelectElement).value; sim.rebuild(); }}
          >
            {#each sim.model.messageTypes as mt (mt.id)}
              <option value={mt.id}>{messageTypeLabel(mt)}</option>
            {/each}
          </select>
          <button class="icon del" title="remove" onclick={() => { system.produces = system.produces.filter((x) => x.id !== p.id); sim.rebuild(); }}>✕</button>
        </div>
        <div class="brow">
          <span class="blabel faint">to</span>
          <select
            value={p.channelId}
            onchange={(e) => { p.channelId = (e.target as HTMLSelectElement).value; sim.rebuild(); }}
          >
            {#each sim.model.channels as c (c.id)}
              <option value={c.id}>{channelLabel(c.id)}</option>
            {/each}
          </select>
        </div>
        <button class="fire-one" title="fire one of these now & watch it cascade" onclick={() => sim.fireProducer(p.channelId, p.messageTypeId, p.payload, { systemId: system.id, bindingId: p.id })}>⚡ Fire one</button>
        <div class="rate">
          <span class="faint mono">{p.ratePerSec.toFixed(1)}/s</span>
          <input type="range" min="0" max="50" step="0.1" bind:value={p.ratePerSec} />
        </div>
        <div class="rate">
          <span class="faint mono" class:bad={(p.poisonRate ?? 0) > 0}>poison {(( p.poisonRate ?? 0) * 100).toFixed(0)}%</span>
          <input type="range" min="0" max="1" step="0.01" value={p.poisonRate ?? 0} oninput={(e) => (p.poisonRate = Number((e.target as HTMLInputElement).value))} />
        </div>
        <details class="vals-d">
          <summary>payload values</summary>
          <PayloadEditor owner={p} type={typeById(p.messageTypeId)} />
        </details>
      </div>
    {/each}
    <button
      class="add"
      onclick={() => {
        if (!sim.model.messageTypes[0] || !sim.model.channels[0]) return;
        system.produces.push({ id: sim.newId('pb'), messageTypeId: sim.model.messageTypes[0].id, channelId: sim.model.channels[0].id, ratePerSec: 1 });
        sim.rebuild();
      }}
    >+ producer</button>

    <div class="sub-title consume">Consumes</div>
    {#each system.consumes as c (c.id)}
      <div class="binding">
        <div class="brow">
          <span class="blabel faint">{c.fromDlq ? 'drains DLQ of' : 'reads'}</span>
          <select
            value={c.channelId}
            onchange={(e) => { c.channelId = (e.target as HTMLSelectElement).value; sim.rebuild(); }}
          >
            {#each sim.model.channels.filter((ch) => isReadable(ch.resourceType)) as ch (ch.id)}
              <option value={ch.id}>{channelLabel(ch.id)}</option>
            {/each}
          </select>
          <button class="icon del" title="remove" onclick={() => { system.consumes = system.consumes.filter((x) => x.id !== c.id); sim.rebuild(); }}>✕</button>
        </div>
        <div class="rate">
          <span class="faint mono">{c.ratePerSec.toFixed(1)}/s</span>
          <input type="range" min="0" max="50" step="0.1" bind:value={c.ratePerSec} />
        </div>
        <div class="rate">
          <span class="faint mono">fail {(c.failureRate * 100).toFixed(0)}%</span>
          <input type="range" min="0" max="1" step="0.01" bind:value={c.failureRate} />
        </div>
        {#if otherSystems(system.id).length}
          <div class="deps">
            <span class="faint">calls (fails if down):</span>
            <div class="dep-chips">
              {#each otherSystems(system.id) as os (os.id)}
                <button class="dep-chip" class:on={(c.dependsOn ?? []).includes(os.id)} onclick={() => toggleDep(c, os.id)}>{os.name}</button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/each}
    <button
      class="add"
      onclick={() => {
        if (!sim.model.channels[0]) return;
        system.consumes.push({ id: sim.newId('cb'), channelId: sim.model.channels[0].id, ratePerSec: 1, failureRate: 0 });
        sim.rebuild();
      }}
    >+ consumer</button>

    <div class="sub-title react">Reacts (consume → emit)</div>
    {#each system.reactions ?? [] as r (r.id)}
      <div class="reaction">
        <div class="rr">
          <span class="faint">on</span>
          <select value={r.whenChannelId} onchange={(e) => { r.whenChannelId = (e.target as HTMLSelectElement).value; sim.rebuild(); }}>
            {#each sim.model.channels as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
          </select>
          <select value={r.whenMessageTypeId ?? ''} onchange={(e) => { const v = (e.target as HTMLSelectElement).value; r.whenMessageTypeId = v || undefined; }}>
            <option value="">any type</option>
            {#each sim.model.messageTypes as mt (mt.id)}<option value={mt.id}>{messageTypeLabel(mt)}</option>{/each}
          </select>
        </div>
        <div class="rr">
          <span class="faint">emit</span>
          <select value={r.emitMessageTypeId} onchange={(e) => { r.emitMessageTypeId = (e.target as HTMLSelectElement).value; sim.rebuild(); }}>
            {#each sim.model.messageTypes as mt (mt.id)}<option value={mt.id}>{messageTypeLabel(mt)}</option>{/each}
          </select>
          <span class="faint">to</span>
          <select value={r.emitChannelId} onchange={(e) => { r.emitChannelId = (e.target as HTMLSelectElement).value; sim.rebuild(); }}>
            {#each sim.model.channels as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
          </select>
          <button class="icon del" title="remove" onclick={() => { system.reactions = (system.reactions ?? []).filter((x) => x.id !== r.id); sim.rebuild(); }}>✕</button>
        </div>
        {#if !system.consumes.some((c) => c.channelId === r.whenChannelId)}
          <div class="warn-note">⚠ add a consumer on this channel — reactions fire on consumption</div>
        {/if}
        <details class="vals-d">
          <summary>emitted payload</summary>
          <PayloadEditor owner={r} type={typeById(r.emitMessageTypeId)} sourceType={r.whenMessageTypeId ? typeById(r.whenMessageTypeId) : undefined} />
        </details>
      </div>
    {/each}
    <button class="add" onclick={addReaction}>+ reaction</button>

    <button class="danger-btn" onclick={() => sim.removeNode(system.id)}>Delete system</button>
  {/if}

  {#if channel}
    <div class="sec-title">Resource</div>
    <label>Name <input bind:value={channel.name} /></label>
    <label
      >Type
      <select
        value={channel.resourceType}
        onchange={(e) => { channel.resourceType = (e.target as HTMLSelectElement).value as ResourceType; if (channel.resourceType === 'sb-subscription' && !channel.filter) channel.filter = { kind: 'all' }; sim.rebuild(); }}
      >
        <option value="sb-queue">Service Bus queue</option>
        <option value="sb-topic">Service Bus topic</option>
        <option value="sb-subscription">SB subscription</option>
        <option value="eg-topic">Event Grid topic</option>
        <option value="eg-subscription">EG event subscription</option>
        <option value="event-hub">Event Hub</option>
        <option value="event-hub-consumer-group">EH consumer group</option>
        <option value="storage-queue">storage queue</option>
      </select>
    </label>

    {#if isChild}
      <label
        >{isCG ? 'Consumer group of' : 'Subscription of'}
        <select value={channel.parentId ?? ''} onchange={(e) => { channel.parentId = (e.target as HTMLSelectElement).value || undefined; sim.rebuild(); }}>
          <option value="">— pick {isCG ? 'hub' : 'topic'} —</option>
          {#each parents as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
        </select>
      </label>
    {/if}

    {#if isSubscription}
      <div class="sub-title filter">Filter</div>
      <select
        class="full"
        value={channel.filter?.kind ?? 'all'}
        onchange={(e) => { channel.filter = (e.target as HTMLSelectElement).value === 'all' ? { kind: 'all' } : { kind: 'correlation' }; sim.rebuild(); }}
      >
        <option value="all">all — accept everything</option>
        <option value="correlation">correlation — match subject / properties</option>
      </select>
      {#if channel.filter?.kind === 'correlation'}
        <label class="sm"
          >subject equals
          <select value={channel.filter.subject ?? ''} onchange={(e) => { if (channel.filter?.kind === 'correlation') channel.filter.subject = (e.target as HTMLSelectElement).value || undefined; }}>
            <option value="">— any —</option>
            {#each sim.model.messageTypes as mt (mt.id)}<option value={messageTypeLabel(mt)}>{messageTypeLabel(mt)}</option>{/each}
          </select>
        </label>
        <div class="props">
          <div class="faint sm-lbl">property equals</div>
          {#each Object.entries(channel.filter.properties ?? {}) as [k, v] (k)}
            <div class="prop-row mono">
              <span>{k} = {String(v)}</span>
              <button class="x" onclick={() => { if (channel.filter?.kind === 'correlation' && channel.filter.properties) { delete channel.filter.properties[k]; } }}>✕</button>
            </div>
          {/each}
          <div class="prop-add">
            <select bind:value={newPropAttr}>
              <option value="">attr</option>
              {#each allAttrNames as a (a)}<option value={a}>{a}</option>{/each}
            </select>
            <input placeholder="value" bind:value={newPropVal} />
            <button onclick={addFilterProp}>+</button>
          </div>
        </div>
      {/if}
    {/if}

    {#if rt === 'apim'}
      <div class="sub-title adv">Synchronous read-side (APIM)</div>
      <label
        >Backend
        <select value={channel.backend ?? ''} onchange={(e) => { channel.backend = (e.target as HTMLSelectElement).value || undefined; sim.rebuild(); }}>
          <option value="">— pick backend system —</option>
          {#each sim.model.systems as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
        </select>
      </label>
      <label>Requests / sec <input type="number" min="0" step="0.1" value={channel.requestRate ?? 0} oninput={(e) => (channel.requestRate = Number((e.target as HTMLInputElement).value) || undefined)} /></label>
      <div class="rate-row">
        <span class="faint mono" class:bad={(channel.backendErrorRate ?? 0) > 0}>5xx rate {((channel.backendErrorRate ?? 0) * 100).toFixed(0)}%</span>
        <input type="range" min="0" max="1" step="0.01" value={channel.backendErrorRate ?? 0} oninput={(e) => (channel.backendErrorRate = Number((e.target as HTMLInputElement).value) || undefined)} />
      </div>
    {:else if isEgSub}
      <div class="sub-title adv">Push delivery (Event Grid)</div>
      <label
        >Endpoint
        <select value={channel.endpoint ?? ''} onchange={(e) => { channel.endpoint = (e.target as HTMLSelectElement).value || undefined; sim.rebuild(); }}>
          <option value="">— pick endpoint —</option>
          {#each endpoints as ep (ep.id)}<option value={ep.id}>{ep.name}</option>{/each}
        </select>
      </label>
      <div class="rate-row">
        <span class="faint mono" class:bad={(channel.pushFailureRate ?? 0) > 0}>push fail {((channel.pushFailureRate ?? 0) * 100).toFixed(0)}%</span>
        <input type="range" min="0" max="1" step="0.01" value={channel.pushFailureRate ?? 0} oninput={(e) => (channel.pushFailureRate = Number((e.target as HTMLInputElement).value) || undefined)} />
      </div>
      <label>Retry max attempts (0 = ∞) <input type="number" min="0" bind:value={channel.maxDeliveryCount} /></label>
      <label
        >Dead-letter to (blob)
        <select value={channel.deadLetterTo ?? ''} onchange={(e) => (channel.deadLetterTo = (e.target as HTMLSelectElement).value || undefined)}>
          <option value="">— drop —</option>
          {#each forwardTargets(channel.id) as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
        </select>
      </label>
    {:else if isHub}
      <div class="hint faint sm">An Event Hub streams to consumer groups (each reads the full stream). Partition key = ordering key on each group.</div>
      <label>Partitions <input type="number" min="1" value={channel.partitionCount ?? 4} oninput={(e) => (channel.partitionCount = Number((e.target as HTMLInputElement).value) || undefined)} /></label>
      <label>Retention seconds <input type="number" min="0" value={channel.retentionSeconds ?? 0} oninput={(e) => (channel.retentionSeconds = Number((e.target as HTMLInputElement).value) || undefined)} /></label>
      <button class="add" onclick={() => sim.addConsumerGroup(channel.id, { x: (channel.position?.x ?? 300) + 240, y: (channel.position?.y ?? 120) + 40 })}>+ consumer group</button>
    {:else if isTopic}
      <div class="hint faint sm">A topic routes to its subscriptions by filter. Drag from this topic to a system to subscribe it, or:</div>
      <button class="add" onclick={() => sim.addSubscription(channel.id, { x: (channel.position?.x ?? 300) + 240, y: (channel.position?.y ?? 120) + 40 })}>+ subscription</button>
    {:else}
      <label>Capacity (0 = ∞) <input type="number" min="0" bind:value={channel.capacity} /></label>
      <label>Max delivery → DLQ (0 = ∞ retry) <input type="number" min="0" bind:value={channel.maxDeliveryCount} /></label>
      <label
        >Ordering key
        <select
          value={channel.orderingKey ?? ''}
          onchange={(e) => { const v = (e.target as HTMLSelectElement).value; channel.orderingKey = v || undefined; if (!v) channel.session = false; sim.rebuild(); }}
        >
          <option value="">— unordered —</option>
          {#each allAttrNames as a (a)}<option value={a}>{a}</option>{/each}
        </select>
      </label>
      {#if channel.orderingKey}
        <label class="chk">
          <input type="checkbox" checked={channel.session ?? false} onchange={(e) => { channel.session = (e.target as HTMLInputElement).checked; sim.rebuild(); }} />
          sessions — per-key order (head-of-line)
        </label>
      {/if}

      {#if showAdvanced}
      <div class="sub-title adv">Advanced (Service Bus)</div>
      <label>TTL seconds (0 = none) <input type="number" min="0" value={channel.ttlSeconds ?? 0} oninput={(e) => (channel.ttlSeconds = Number((e.target as HTMLInputElement).value) || undefined)} /></label>
      <div class="rate-row">
        <span class="faint mono" class:bad={(channel.lockExpiryRate ?? 0) > 0}>peek-lock expiry {((channel.lockExpiryRate ?? 0) * 100).toFixed(0)}%</span>
        <input type="range" min="0" max="1" step="0.01" value={channel.lockExpiryRate ?? 0} oninput={(e) => (channel.lockExpiryRate = Number((e.target as HTMLInputElement).value) || undefined)} />
      </div>
      <label
        >Dedup window s (0 = off)
        <input type="number" min="0" value={channel.dedupWindowSeconds ?? 0} oninput={(e) => (channel.dedupWindowSeconds = Number((e.target as HTMLInputElement).value) || undefined)} />
      </label>
      {#if channel.dedupWindowSeconds}
        <label class="sm"
          >dedup on
          <select value={channel.dedupKey ?? ''} onchange={(e) => (channel.dedupKey = (e.target as HTMLSelectElement).value || undefined)}>
            <option value="">— pick attr —</option>
            {#each allAttrNames as a (a)}<option value={a}>{a}</option>{/each}
          </select>
        </label>
      {/if}
      <label
        >Auto-forward to
        <select value={channel.autoForwardTo ?? ''} onchange={(e) => { channel.autoForwardTo = (e.target as HTMLSelectElement).value || undefined; sim.rebuild(); }}>
          <option value="">— none —</option>
          {#each forwardTargets(channel.id) as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
        </select>
      </label>
      {/if}

      <div class="dlq-info mono faint">intrinsic DLQ depth: <b>{(sim.frame, sim.engine.channelDlqDepth(channel.id))}</b></div>
    {/if}

    <button class="danger-btn" onclick={() => sim.removeNode(channel.id)}>Delete resource</button>
  {/if}
</div>

<style>
  .inspector { padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
  .empty { padding: 18px 4px; font-size: 12px; line-height: 1.7; }
  .tip { font-size: 11px; color: var(--text-faint); }
  .sec-title { font-weight: 700; font-size: 13px; letter-spacing: 0.03em; }
  .sub-title { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; margin-top: 8px; }
  .sub-title.produce { color: var(--produce); }
  .sub-title.consume { color: var(--consume); }
  .sub-title.react { color: var(--topic); }
  .sub-title.filter { color: var(--consume); }
  .sub-title.adv { color: var(--text-dim); }
  .rate-row { display: grid; grid-template-columns: 130px 1fr; gap: 6px; align-items: center; font-size: 11px; }
  .rate-row .bad { color: var(--danger); }
  select.full { width: 100%; font-size: 11px; }
  label.sm { font-size: 10.5px; }
  .hint.sm { font-size: 10px; line-height: 1.5; }
  .props { display: flex; flex-direction: column; gap: 4px; padding: 6px; background: var(--bg-1); border: 1px solid var(--border); border-radius: var(--radius-sm); }
  .sm-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
  .prop-row { display: flex; justify-content: space-between; align-items: center; font-size: 11px; }
  .prop-row .x { padding: 0 5px; font-size: 10px; color: var(--text-faint); background: transparent; border: none; }
  .prop-row .x:hover { color: var(--danger); }
  .prop-add { display: grid; grid-template-columns: 1fr 1fr auto; gap: 4px; }
  .prop-add select, .prop-add input { min-width: 0; font-size: 11px; }
  .dlq-info { font-size: 10.5px; margin-top: 2px; }
  .dlq-info b { color: var(--danger); }
  label { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--text-dim); }
  label input, label select { color: var(--text); }
  label.chk { flex-direction: row; align-items: center; gap: 6px; }
  .binding {
    display: flex; flex-direction: column; gap: 6px; overflow: hidden;
    padding: 8px; background: var(--bg-1); border: 1px solid var(--border); border-radius: var(--radius-sm);
  }
  .brow { display: flex; align-items: center; gap: 6px; }
  .brow select { flex: 1; min-width: 0; }
  .blabel { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.04em; min-width: 26px; }
  .binding .rate { display: grid; grid-template-columns: 76px 1fr; gap: 6px; align-items: center; }
  .fire-one { font-size: 11px; color: var(--warn); border-color: var(--warn); background: oklch(80% 0.16 85 / 0.08); }
  .fire-one:hover { background: oklch(80% 0.16 85 / 0.16); }
  .fire-one:active { transform: scale(0.97); }
  .rate .bad { color: var(--danger); }
  .status-btn { align-self: flex-start; font-size: 11px; border-color: var(--produce); color: var(--produce); background: transparent; }
  .status-btn.down { border-color: var(--danger); color: var(--danger); background: oklch(66% 0.2 25 / 0.1); }
  .deps { display: flex; flex-direction: column; gap: 4px; font-size: 10.5px; }
  .dep-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .dep-chip { font-size: 10px; padding: 1px 6px; background: var(--bg-2); border: 1px solid var(--border); color: var(--text-dim); }
  .dep-chip.on { border-color: var(--warn); color: var(--warn); background: oklch(80% 0.16 85 / 0.1); }
  .del { color: var(--text-faint); padding: 2px 6px; }
  .del:hover { color: var(--danger); }
  .add { align-self: flex-start; font-size: 11px; color: var(--text-dim); }
  .reaction {
    display: flex; flex-direction: column; gap: 5px;
    padding: 7px; background: var(--bg-1); border-left: 2px solid var(--topic); border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  }
  .rr { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
  .rr select { flex: 1; min-width: 0; font-size: 11px; padding: 2px 4px; }
  .warn-note { font-size: 10px; color: var(--warn); }
  .vals-d { grid-column: 1 / -1; }
  .vals-d summary { font-size: 10.5px; color: var(--text-faint); cursor: pointer; padding: 2px 0; }
  .vals-d[open] summary { color: var(--text-dim); margin-bottom: 4px; }
  .danger-btn { margin-top: 14px; border-color: var(--danger); color: var(--danger); background: transparent; }
  .danger-btn:hover { background: oklch(66% 0.2 25 / 0.12); }
</style>
