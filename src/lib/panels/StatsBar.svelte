<script lang="ts">
  import { sim } from '../sim.svelte';
  const t = $derived.by(() => {
    sim.frame;
    return sim.engine.totals();
  });
</script>

<footer class="stats mono">
  <span class="stat"><b>{t.published}</b><span class="faint">published</span></span>
  <span class="stat produce"><b>{t.born}</b><span class="faint">born</span></span>
  <span class="stat consume"><b>{t.consumed}</b><span class="faint">consumed</span></span>
  <span class="stat warn"><b>{t.inFlight}</b><span class="faint">in-flight</span></span>
  <span class="stat danger"><b>{t.deadLettered}</b><span class="faint">dead-lettered</span></span>
  {#if t.discarded > 0}<span class="stat danger"><b>{t.discarded}</b><span class="faint">discarded</span></span>{/if}
  {#if t.rejected > 0}<span class="stat danger"><b>{t.rejected}</b><span class="faint">rejected</span></span>{/if}
  {#if t.duplicates > 0}<span class="stat danger"><b>{t.duplicates}</b><span class="faint">duplicates</span></span>{/if}
  {#if t.deduped > 0}<span class="stat"><b>{t.deduped}</b><span class="faint">deduped</span></span>{/if}
  <span class="spacer"></span>
  <span class="stat faint">
    {t.born === t.consumed + t.discarded + t.inFlight ? '✓ conserved' : '⚠ accounting drift'}
  </span>
</footer>

<style>
  .stats {
    display: flex; align-items: center; gap: 20px;
    padding: 6px 14px; background: var(--bg-1); border-top: 1px solid var(--border);
    font-size: 12px; flex-shrink: 0;
  }
  .stat { display: flex; align-items: baseline; gap: 5px; }
  .stat b { font-size: 14px; }
  .stat .faint { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; }
  .produce b { color: var(--produce); }
  .consume b { color: var(--consume); }
  .warn b { color: var(--warn); }
  .danger b { color: var(--danger); }
  .spacer { flex: 1; }
</style>
