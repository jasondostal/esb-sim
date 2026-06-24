<script lang="ts">
  import type { MessageType, ValueSpec } from '../engine/model';

  // `owner` is the producer binding or reaction whose `.payload` we edit.
  // Payload value edits are read live by the engine, so no rebuild is needed.
  let {
    owner,
    type,
    sourceType,
  }: {
    owner: { payload?: Record<string, ValueSpec> };
    type: MessageType | undefined;
    sourceType?: MessageType;
  } = $props();

  const attrs = $derived(type ? Object.entries(type.attributes) : []);
  const sourceAttrs = $derived(sourceType ? Object.keys(sourceType.attributes) : []);

  const kindOf = (attr: string): string => owner.payload?.[attr]?.kind ?? 'auto';

  function setKind(attr: string, kind: string) {
    owner.payload ??= {};
    if (kind === 'auto') {
      delete owner.payload[attr];
    } else if (kind === 'static') {
      owner.payload[attr] = { kind: 'static', value: '' };
    } else if (kind === 'sequence') {
      owner.payload[attr] = { kind: 'sequence', prefix: `${attr}-` };
    } else if (kind === 'copy') {
      owner.payload[attr] = { kind: 'copy', from: sourceAttrs[0] ?? attr };
    } else if (kind === 'choice') {
      owner.payload[attr] = { kind: 'choice', choices: [{ value: 'a', weight: 1 }, { value: 'b', weight: 1 }] };
    }
  }

  const spec = (attr: string) => owner.payload?.[attr] as any;
  function set(attr: string, field: string, v: string) {
    const s = owner.payload?.[attr] as any;
    if (s) s[field] = v;
  }
  function setChoice(attr: string, i: number, field: 'value' | 'weight', v: string) {
    const s = owner.payload?.[attr] as any;
    if (s?.choices?.[i]) s.choices[i][field] = field === 'weight' ? Number(v) || 0 : v;
  }
  function addChoice(attr: string) {
    const s = owner.payload?.[attr] as any;
    s?.choices?.push({ value: '', weight: 1 });
  }
  function removeChoice(attr: string, i: number) {
    const s = owner.payload?.[attr] as any;
    s?.choices?.splice(i, 1);
  }
</script>

{#if attrs.length}
  <div class="payload">
    {#each attrs as [attr, t] (attr)}
      <div class="prow">
        <span class="pk mono">{attr}<span class="faint">:{t}</span></span>
        <select value={kindOf(attr)} onchange={(e) => setKind(attr, (e.target as HTMLSelectElement).value)}>
          <option value="auto">auto</option>
          <option value="static">static</option>
          <option value="sequence">sequence</option>
          <option value="choice">choice</option>
          {#if sourceType}<option value="copy">copy</option>{/if}
        </select>
        {#if kindOf(attr) === 'static'}
          <input value={String(spec(attr)?.value ?? '')} oninput={(e) => set(attr, 'value', (e.target as HTMLInputElement).value)} placeholder="value" />
        {:else if kindOf(attr) === 'sequence'}
          <input value={String(spec(attr)?.prefix ?? '')} oninput={(e) => set(attr, 'prefix', (e.target as HTMLInputElement).value)} placeholder="prefix" />
        {:else if kindOf(attr) === 'copy'}
          <select value={String(spec(attr)?.from ?? '')} onchange={(e) => set(attr, 'from', (e.target as HTMLSelectElement).value)}>
            {#each sourceAttrs as sa (sa)}<option value={sa}>{sa}</option>{/each}
          </select>
        {:else}
          <span class="faint auto-note">from type</span>
        {/if}
      </div>
      {#if kindOf(attr) === 'choice'}
        <div class="choices">
          {#each spec(attr)?.choices ?? [] as ch, i (i)}
            <div class="crow">
              <input value={String(ch.value ?? '')} oninput={(e) => setChoice(attr, i, 'value', (e.target as HTMLInputElement).value)} placeholder="value" />
              <input type="number" min="0" value={ch.weight ?? 1} oninput={(e) => setChoice(attr, i, 'weight', (e.target as HTMLInputElement).value)} title="weight" />
              <button class="x" onclick={() => removeChoice(attr, i)}>✕</button>
            </div>
          {/each}
          <button class="addc" onclick={() => addChoice(attr)}>+ choice</button>
        </div>
      {/if}
    {/each}
  </div>
{:else}
  <div class="faint none">no attributes</div>
{/if}

<style>
  .payload { display: flex; flex-direction: column; gap: 4px; }
  .prow { display: grid; grid-template-columns: 1fr auto 1.1fr; gap: 4px; align-items: center; }
  .pk { font-size: 10.5px; color: var(--text); }
  .prow select, .prow input { font-size: 11px; padding: 2px 4px; }
  .auto-note, .none { font-size: 10px; }
  .choices { display: flex; flex-direction: column; gap: 3px; margin: 2px 0 4px 8px; padding-left: 6px; border-left: 1px solid var(--border); }
  .crow { display: grid; grid-template-columns: 1fr 48px auto; gap: 4px; align-items: center; }
  .crow input { font-size: 11px; padding: 2px 4px; }
  .crow .x { padding: 0 5px; font-size: 10px; color: var(--text-faint); background: transparent; border: none; }
  .addc { align-self: flex-start; font-size: 10px; color: var(--text-dim); }
</style>
