<script lang="ts">
  import { onMount } from 'svelte';
  import { sim } from './lib/sim.svelte';
  import Toolbar from './lib/panels/Toolbar.svelte';
  import LeftPanel from './lib/panels/LeftPanel.svelte';
  import Inspector from './lib/panels/Inspector.svelte';
  import TracePanel from './lib/panels/TracePanel.svelte';
  import StatsBar from './lib/panels/StatsBar.svelte';
  import AlertsBar from './lib/panels/AlertsBar.svelte';
  import Canvas from './lib/canvas/Canvas.svelte';

  let narrow = $state(false);
  let drawer = $state<'left' | 'right' | null>(null);

  onMount(() => {
    sim.start();
    const mq = window.matchMedia('(max-width: 860px)');
    const apply = () => { narrow = mq.matches; if (!narrow) drawer = null; };
    apply();
    mq.addEventListener('change', apply);
    return () => { sim.stop(); mq.removeEventListener('change', apply); };
  });

  // On a phone, opening the inspector on tap-select is the expected gesture.
  $effect(() => {
    if (narrow && sim.selectedNodeId) drawer = 'right';
  });

  const alertCount = $derived(sim.alerts.length);

  function toggle(which: 'left' | 'right') {
    drawer = drawer === which ? null : which;
  }

  function onkeydown(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) return;
    if (e.key === ' ') { e.preventDefault(); sim.togglePlay(); }
    else if (e.key === 'r') sim.reset();
    else if (e.key === 's' && !sim.playing) sim.step(0.25);
    else if (e.key === 'Escape') { sim.selectNode(null); sim.selectMessageType(null); drawer = null; }
  }
</script>

<svelte:window {onkeydown} />

<Toolbar />
<main class:narrow>
  <div class="dock left" class:open={drawer === 'left'}><LeftPanel /></div>
  <Canvas />
  <div class="dock right" class:open={drawer === 'right'}>
    <div class="insp"><Inspector /></div>
    <div class="trace"><TracePanel /></div>
  </div>
</main>
{#if !narrow}<AlertsBar />{/if}
{#if !narrow}<StatsBar />{/if}

{#if narrow && drawer}
  <button class="backdrop" aria-label="close panel" onclick={() => (drawer = null)}></button>
{/if}

{#if narrow}
  <nav class="mobtabs">
    <button class:active={drawer === 'left'} onclick={() => toggle('left')}>≡ Build</button>
    <button class="play" onclick={() => sim.togglePlay()}>{sim.playing ? '❚❚ Pause' : '▶ Play'}</button>
    <button class:active={drawer === 'right'} onclick={() => toggle('right')}>
      ⚙ Inspect{#if alertCount > 0}<span class="badge">{alertCount}</span>{/if}
    </button>
  </nav>
{/if}

<style>
  main { flex: 1; display: flex; min-height: 0; position: relative; }
  .dock { display: flex; flex-direction: column; min-height: 0; background: var(--bg-1); flex-shrink: 0; }
  .dock.left { width: 250px; border-right: 1px solid var(--border); }
  .dock.right { width: 300px; border-left: 1px solid var(--border); }
  .insp { flex: 1 1 auto; overflow-y: auto; min-height: 0; }
  .trace { flex: 0 0 auto; max-height: 42%; overflow-y: auto; border-top: 1px solid var(--border); }

  /* ---- phone: panels become slide-in drawers over a full-width canvas ---- */
  @media (max-width: 860px) {
    .dock {
      position: absolute; top: 0; bottom: 0; z-index: 30;
      width: min(86vw, 340px); box-shadow: 0 0 30px oklch(0% 0 0 / 0.5);
      transition: transform 0.22s ease;
    }
    .dock.left { left: 0; transform: translateX(-102%); }
    .dock.right { right: 0; left: auto; transform: translateX(102%); }
    .dock.left.open, .dock.right.open { transform: translateX(0); }
    .insp { max-height: 50%; }
  }

  .backdrop {
    position: fixed; inset: 0; z-index: 25; border: none;
    background: oklch(0% 0 0 / 0.45);
  }
  .mobtabs {
    display: flex; gap: 8px; padding: 8px 10px env(safe-area-inset-bottom, 8px);
    background: var(--bg-1); border-top: 1px solid var(--border); z-index: 40; flex-shrink: 0;
  }
  .mobtabs button {
    flex: 1; min-height: 44px; font-size: 14px; display: flex; align-items: center;
    justify-content: center; gap: 6px;
  }
  .mobtabs button.active { border-color: var(--accent); background: var(--accent-bg); }
  .mobtabs .play { flex: 1.2; background: var(--accent-bg); border-color: var(--accent); }
  .badge {
    background: var(--danger); color: white; border-radius: 10px; font-size: 11px;
    padding: 0 6px; min-width: 18px; text-align: center;
  }
</style>
