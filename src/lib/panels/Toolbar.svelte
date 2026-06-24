<script lang="ts">
  import { sim } from '../sim.svelte';
  import { exportAsbEmulator } from '../engine/asb-export';

  let fileInput: HTMLInputElement;
  let loadError = $state<string | null>(null);
  let notice = $state<string | null>(null);

  function download(text: string, name: string, type = 'application/json') {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function save() {
    download(sim.toJSON(), `${sim.model.name.replace(/\s+/g, '-').toLowerCase() || 'bus'}.json`);
  }

  function exportAsb() {
    const { config, skipped } = exportAsbEmulator(sim.model);
    download(JSON.stringify(config, null, 2), 'servicebus-emulator-config.json');
    notice = skipped.length
      ? `Service Bus entities exported. Not Service Bus (skipped): ${skipped.join(', ')}`
      : 'Service Bus emulator config exported.';
  }

  async function onFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    loadError = null;
    try {
      sim.loadJSON(await file.text());
    } catch (err) {
      loadError = (err as Error).message;
    }
    fileInput.value = '';
  }
</script>

<header class="toolbar">
  <div class="brand">esb<span class="dot">·</span>sim</div>

  <div class="group">
    <button class="primary" onclick={() => sim.togglePlay()}>
      {sim.playing ? '❚❚ Pause' : '▶ Play'}
    </button>
    <button onclick={() => sim.step(0.25)} disabled={sim.playing} title="step 0.25s">⏭ Step</button>
    <button onclick={() => sim.reset()} title="reset to t=0">↺ Reset</button>
  </div>

  <div class="group">
    <span class="lbl faint">speed</span>
    <input type="range" min="0.1" max="20" step="0.1" bind:value={sim.speed} style="width:90px" />
    <span class="mono val">{sim.speed.toFixed(1)}×</span>
  </div>

  <div class="group">
    <span class="lbl faint mono">t={sim.frame ? sim.engine.time.toFixed(1) : sim.engine.time.toFixed(1)}s</span>
  </div>

  <div class="group">
    <span class="lbl faint">seed</span>
    <input
      type="number"
      style="width:64px"
      value={sim.model.seed}
      onchange={(e) => sim.setSeed(Number((e.target as HTMLInputElement).value) || 0)}
    />
  </div>

  <div class="spacer"></div>

  <div class="group">
    <select
      class="scen"
      title="load a scenario"
      onchange={(e) => {
        const v = e.currentTarget.value;
        if (v === '__default') sim.loadScenario();
        else if (v === '__ordering') sim.loadOrdering();
        else if (v === '__azure') sim.loadAzureAll();
        else if (v === '__validation') sim.loadAccountValidation();
        else if (v) sim.loadNamed(v);
        e.currentTarget.value = '';
      }}
    >
      <option value="">Load scenario…</option>
      <option value="__default">Northwind (default)</option>
      <option value="__azure">Northwind on Azure (all services)</option>
      <option value="__validation">Account validation &amp; exceptions</option>
      <option value="__ordering">Ordering hazard</option>
      {#each sim.savedScenarios as name (name)}
        <option value={name}>{name}</option>
      {/each}
    </select>
    <button onclick={() => { const n = prompt('Save scenario as:', sim.model.name); if (n) sim.saveNamed(n); }}>💾 Save as</button>
    <button onclick={() => sim.clearModel()} title="empty model">Clear</button>
    <button onclick={save} title="download model JSON">⤓</button>
    <button onclick={() => fileInput.click()} title="load JSON file">⤒</button>
    <button onclick={exportAsb} title="export Service Bus emulator Config.json">⤓ ASB</button>
    <input bind:this={fileInput} type="file" accept="application/json" onchange={onFile} hidden />
  </div>
</header>

{#if loadError}
  <button class="err mono" onclick={() => (loadError = null)}>
    {loadError} <span class="faint">(click to dismiss)</span>
  </button>
{/if}
{#if notice}
  <button class="notice mono" onclick={() => (notice = null)}>
    {notice} <span class="faint">(click to dismiss)</span>
  </button>
{/if}

<style>
  .toolbar {
    display: flex; align-items: center; gap: 14px;
    padding: 7px 12px; background: var(--bg-1); border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .brand { font-weight: 800; letter-spacing: -0.02em; font-size: 15px; }
  .brand .dot { color: var(--accent); }
  .group { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .spacer { flex: 1; }

  /* phone: a single horizontally-scrollable row instead of wrapping tall */
  @media (max-width: 860px) {
    .toolbar { gap: 10px; overflow-x: auto; flex-wrap: nowrap; -webkit-overflow-scrolling: touch; }
    .toolbar::-webkit-scrollbar { height: 0; }
    .brand { display: none; }
    .spacer { display: none; }
  }
  .lbl { font-size: 11px; }
  .val { font-size: 12px; min-width: 34px; }
  .err {
    display: block; width: 100%; text-align: left;
    padding: 6px 12px; background: oklch(66% 0.2 25 / 0.15);
    color: var(--danger); border: none; border-bottom: 1px solid var(--danger);
    border-radius: 0; font-size: 12px; cursor: pointer;
  }
  .err:hover { background: oklch(66% 0.2 25 / 0.22); }
  .notice {
    display: block; width: 100%; text-align: left;
    padding: 6px 12px; background: var(--accent-bg); color: var(--text);
    border: none; border-bottom: 1px solid var(--accent); border-radius: 0; font-size: 12px; cursor: pointer;
  }
</style>
