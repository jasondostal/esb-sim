<script lang="ts">
  import { sim } from '../sim.svelte';

  const alerts = $derived(sim.alerts);
  const reds = $derived(alerts.filter((a) => a.level === 'red').length);
  const ambers = $derived(alerts.filter((a) => a.level === 'amber').length);
</script>

<div class="alerts-bar" class:has-red={reds > 0} class:has-amber={reds === 0 && ambers > 0}>
  {#if alerts.length === 0}
    <span class="ok mono">✓ no faults detected</span>
  {:else}
    <span class="count mono">
      {#if reds}<b class="red">{reds} critical</b>{/if}
      {#if reds && ambers}·{/if}
      {#if ambers}<b class="amber">{ambers} warning</b>{/if}
    </span>
    <div class="chips">
      {#each alerts as a (a.nodeId + a.kind)}
        <button class="chip {a.level}" title="focus node" onclick={() => sim.selectNode(a.nodeId)}>
          <span class="dot"></span>{a.message}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .alerts-bar {
    display: flex; align-items: center; gap: 12px;
    padding: 5px 12px; background: var(--bg-1); border-top: 1px solid var(--border);
    flex-shrink: 0; min-height: 30px; overflow: hidden;
  }
  .alerts-bar.has-red { background: oklch(24% 0.06 25); }
  .alerts-bar.has-amber { background: oklch(24% 0.04 85); }
  .ok { font-size: 11.5px; color: var(--produce); }
  .count { font-size: 11px; white-space: nowrap; }
  .count .red { color: var(--danger); }
  .count .amber { color: var(--warn); }
  .chips { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 1px; }
  .chip {
    display: flex; align-items: center; gap: 6px; white-space: nowrap;
    font-size: 11px; padding: 2px 8px; background: var(--bg-2); border: 1px solid var(--border);
  }
  .chip .dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
  .chip.red { border-color: var(--danger); }
  .chip.red .dot { background: var(--danger); box-shadow: 0 0 5px var(--danger); }
  .chip.amber { border-color: var(--warn); }
  .chip.amber .dot { background: var(--warn); }
</style>
