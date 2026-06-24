<script lang="ts">
  import { sim } from '../sim.svelte';
  import { messageTypeLabel, type AttributeType, type MessageIntent } from '../engine/model';

  let newEntity = $state('customer');
  let newAction = $state('created');
  let newIntent = $state<MessageIntent>('event');

  let newAttrName = $state('');
  let newAttrType = $state<AttributeType>('string');

  const selected = $derived(sim.model.messageTypes.find((m) => m.id === sim.selectedMessageTypeId));

  function addType() {
    const e = newEntity.trim();
    const a = newAction.trim();
    if (!e || !a) return;
    const mt = sim.addMessageType(e, a, newIntent);
    sim.selectMessageType(mt.id);
  }

  function addAttr() {
    const n = newAttrName.trim();
    if (!n || !selected) return;
    selected.attributes[n] = newAttrType;
    newAttrName = '';
  }

  function removeAttr(name: string) {
    if (selected) delete selected.attributes[name];
  }

  const intentGlyph: Record<MessageIntent, string> = { event: '⚡', command: '➤', document: '📄' };
</script>

<aside class="left">
  <div class="block">
    <div class="block-title">Add to canvas</div>
    <div class="palette">
      <button onclick={() => sim.addSystem('system')}>＋ System</button>
      <button onclick={() => sim.addSystem('function')}>＋ Function</button>
      <button onclick={() => sim.addResource('apim')}>＋ APIM</button>
      <button onclick={() => sim.addResource('sb-queue')}>＋ SB Queue</button>
      <button onclick={() => sim.addResource('sb-topic')}>＋ SB Topic</button>
      <button onclick={() => sim.addResource('eg-topic')}>＋ EG Topic</button>
      <button onclick={() => sim.addResource('event-hub')}>＋ Event Hub</button>
      <button onclick={() => sim.addResource('storage-queue')}>＋ Storage Q</button>
    </div>
  </div>

  <div class="block grow">
    <div class="block-title">
      Message types
      {#if sim.selectedMessageTypeId}<button class="clear-trace" onclick={() => sim.selectMessageType(null)}>clear trace</button>{/if}
    </div>
    <div class="hint faint">Click a type to trace its producers, channels &amp; consumers.</div>
    <ul class="types">
      {#each sim.model.messageTypes as mt (mt.id)}
        <li>
          <button
            class="type intent-{mt.intent}"
            class:active={sim.selectedMessageTypeId === mt.id}
            onclick={() => sim.selectMessageType(mt.id)}
          >
            <span class="ig" title={mt.intent}>{intentGlyph[mt.intent]}</span>
            <span class="entity">{mt.entity}</span><span class="sep faint">.</span><span class="action">{mt.action}</span>
            {#if Object.keys(mt.attributes).length > 0}
              <span class="attrs faint mono">{Object.keys(mt.attributes).length}</span>
            {/if}
          </button>
        </li>
      {/each}
    </ul>

    {#if selected}
      <div class="attr-editor">
        <div class="ae-title faint">
          attributes of <span class="mono">{messageTypeLabel(selected)}</span>
        </div>
        {#each Object.entries(selected.attributes) as [name, t] (name)}
          <div class="attr-row mono">
            <span class="an">{name}</span><span class="at faint">{t}</span>
            <button class="x" title="remove" onclick={() => removeAttr(name)}>✕</button>
          </div>
        {/each}
        <div class="attr-add">
          <input placeholder="attribute" bind:value={newAttrName} onkeydown={(e) => e.key === 'Enter' && addAttr()} />
          <select bind:value={newAttrType}>
            <option value="string">string</option>
            <option value="number">number</option>
            <option value="boolean">boolean</option>
            <option value="date">date</option>
          </select>
          <button onclick={addAttr}>+</button>
        </div>
      </div>
    {/if}
  </div>

  <div class="block">
    <div class="block-title">New message type</div>
    <div class="newtype">
      <input placeholder="entity" bind:value={newEntity} />
      <span class="sep faint">.</span>
      <input placeholder="action" bind:value={newAction} />
    </div>
    <div class="newtype2">
      <select bind:value={newIntent}>
        <option value="event">event (past-tense, topic)</option>
        <option value="command">command (imperative, queue)</option>
        <option value="document">document</option>
      </select>
      <button onclick={addType}>Add</button>
    </div>
  </div>
</aside>

<style>
  .left {
    width: 100%; height: 100%; background: var(--bg-1);
    display: flex; flex-direction: column;
  }
  .block { padding: 11px 12px; border-bottom: 1px solid var(--border); }
  .block.grow { flex: 1; overflow-y: auto; display: flex; flex-direction: column; min-height: 0; }
  .block-title {
    font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-dim);
    margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center;
  }
  .clear-trace { font-size: 10px; padding: 1px 6px; text-transform: none; letter-spacing: 0; }
  .palette { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .hint { font-size: 10.5px; margin-bottom: 8px; line-height: 1.5; }
  .types { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
  .type {
    width: 100%; text-align: left; background: var(--bg-2); border: 1px solid transparent;
    display: flex; align-items: baseline; gap: 4px;
  }
  .type:hover { border-color: var(--border-strong); }
  .type.active { border-color: var(--accent); background: var(--accent-bg); }
  .ig { font-size: 10px; opacity: 0.85; }
  .intent-command .action { color: var(--warn); }
  .intent-document .action { color: var(--text-dim); }
  .entity { color: var(--text); font-weight: 600; }
  .action { color: var(--topic); }
  .attrs { margin-left: auto; font-size: 10px; }
  .attr-editor { margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--border); }
  .ae-title { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 6px; }
  .attr-row { display: flex; align-items: baseline; gap: 6px; font-size: 11px; padding: 2px 0; }
  .attr-row .an { color: var(--text); }
  .attr-row .at { font-size: 10px; margin-left: auto; }
  .attr-row .x { padding: 0 5px; font-size: 10px; color: var(--text-faint); background: transparent; border: none; }
  .attr-row .x:hover { color: var(--danger); }
  .attr-add { display: grid; grid-template-columns: 1fr auto auto; gap: 4px; margin-top: 6px; }
  .attr-add input { min-width: 0; }
  .newtype { display: flex; align-items: center; gap: 4px; }
  .newtype input { width: 100%; min-width: 0; }
  .newtype2 { display: flex; gap: 4px; margin-top: 5px; }
  .newtype2 select { flex: 1; min-width: 0; }
</style>
