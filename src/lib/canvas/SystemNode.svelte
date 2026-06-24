<script lang="ts">
  import { Handle, Position, type NodeProps } from '@xyflow/svelte';
  import { sim } from '../sim.svelte';

  let { id }: NodeProps = $props();

  const system = $derived(sim.model.systems.find((s) => s.id === id));
  const stats = $derived.by(() => {
    sim.frame; // re-read live each tick
    return sim.engine.systemStats(id);
  });

  const produces = $derived(system ? system.produces.length > 0 : false);
  const consumes = $derived(system ? system.consumes.length > 0 : false);

  const dimmed = $derived(
    sim.highlight ? !sim.highlight.systems.has(id) : false,
  );
  const selected = $derived(sim.selectedNodeId === id);
  const down = $derived(system?.down === true);
  const health = $derived(sim.healthByNode.get(id) ?? 'ok');
  const ping = $derived(sim.pinged.get(id));
</script>

<div
  class="node system"
  class:dimmed
  class:selected
  class:down
  class:h-red={health === 'red'}
  class:h-amber={health === 'amber'}
  role="button"
  tabindex="0"
  onclick={(e) => {
    e.stopPropagation();
    sim.selectNode(id);
  }}
  onkeydown={(e) => e.key === 'Enter' && sim.selectNode(id)}
>
  <Handle type="target" position={Position.Left} />
  {#key ping}{#if ping}<span class="ping-ring"></span>{/if}{/key}
  <button
    class="power"
    class:off={down}
    title={down ? 'down — click to bring online' : 'online — click to take down'}
    onclick={(e) => { e.stopPropagation(); sim.toggleDown(id); }}
  >⏻</button>
  <div class="title">{#if system?.kind === 'function'}<span class="fn-badge">λ</span> {/if}{system?.name ?? id}</div>
  <div class="kind faint">{down ? 'DOWN' : system?.kind}</div>
  <div class="metrics mono">
    {#if produces}<span class="m produce" title="published">▲ {stats.published}</span>{/if}
    {#if consumes}<span class="m consume" title="consumed">▼ {stats.consumed}</span>{/if}
  </div>
  <Handle type="source" position={Position.Right} />
</div>

<style>
  .node {
    position: relative;
    min-width: 150px;
    padding: 9px 11px;
    background: var(--bg-2);
    border: 1px solid var(--border-strong);
    border-left: 3px solid var(--text-faint);
    border-radius: var(--radius);
    transition: opacity 0.15s, border-color 0.12s, box-shadow 0.12s;
  }
  .system { border-left-color: var(--accent); }
  .dimmed { opacity: 0.28; }
  .selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent), 0 6px 18px oklch(0% 0 0 / 0.4);
  }
  .h-amber { box-shadow: 0 0 14px oklch(80% 0.16 85 / 0.4); border-color: var(--warn); }
  .h-red { box-shadow: 0 0 16px oklch(66% 0.2 25 / 0.5); border-color: var(--danger); }
  .down {
    border-left-color: var(--danger);
    background: oklch(26% 0.05 25);
  }
  .ping-ring {
    position: absolute; inset: -3px; border-radius: var(--radius);
    border: 2px solid var(--warn); pointer-events: none;
    animation: ping 0.6s ease-out forwards;
  }
  @keyframes ping {
    0% { opacity: 0.95; transform: scale(1); }
    100% { opacity: 0; transform: scale(1.28); }
  }
  .power {
    position: absolute; top: 5px; right: 5px;
    padding: 1px 4px; font-size: 11px; line-height: 1;
    background: transparent; border: none; color: var(--produce); opacity: 0.7;
  }
  .power:hover { opacity: 1; }
  .power.off { color: var(--danger); opacity: 1; }
  .title { font-weight: 600; color: var(--text); padding-right: 14px; }
  .fn-badge { color: var(--produce); font-family: var(--mono); }
  .kind { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
  .metrics { margin-top: 6px; display: flex; gap: 10px; font-size: 12px; }
  .m.produce { color: var(--produce); }
  .m.consume { color: var(--consume); }
</style>
