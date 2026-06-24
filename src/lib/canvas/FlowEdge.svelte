<script lang="ts">
  import { BaseEdge, getBezierPath, type EdgeProps } from '@xyflow/svelte';
  import { sim, PULSE_MS } from '../sim.svelte';

  let {
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    markerEnd,
    data,
  }: EdgeProps = $props();

  const role = $derived((data?.role as string) ?? 'produce');
  const path = $derived(
    getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })[0],
  );

  const roleColor: Record<string, string> = {
    produce: 'var(--produce)',
    consume: 'var(--consume)',
    react: 'var(--topic)',
    route: 'var(--topic)',
    dlq: 'var(--danger)',
  };
  const pulseColor: Record<string, string> = {
    produce: 'var(--produce)',
    deliver: 'var(--consume)',
    react: 'var(--topic)',
    route: 'var(--topic)',
    inject: 'var(--accent)',
  };

  const color = $derived(roleColor[role] ?? 'var(--produce)');
  const hl = $derived(sim.highlight);
  const active = $derived(hl ? hl.edges.has(id) : true);
  const opacity = $derived(hl && !active ? 0.1 : hl && active ? 0.95 : 0.5);
  const width = $derived(hl && active ? 2.2 : 1.4);
  const dash = $derived(role === 'dlq' || role === 'route' ? 'stroke-dasharray:5 4;' : '');

  // Dots are positioned in JS off sim.clock (bumped each rAF frame): we lerp each
  // dot from source→target by its elapsed fraction. SMIL <animate begin="0s"> is
  // unreliable for elements inserted mid-session — it jumps straight to the end.
  const dots = $derived(
    sim.pulses
      .filter((p) => p.edgeId === id)
      .map((p) => {
        const prog = Math.min(1, Math.max(0, (sim.clock - p.t0) / PULSE_MS));
        return {
          key: p.key,
          watched: p.watched,
          kind: p.kind,
          cx: sourceX + (targetX - sourceX) * prog,
          cy: sourceY + (targetY - sourceY) * prog,
        };
      }),
  );
</script>

<BaseEdge
  {path}
  {markerEnd}
  style={`stroke:${color};stroke-opacity:${opacity};stroke-width:${width}px;${dash}`}
/>

{#if sourceX && targetX}
{#each dots as d (d.key)}
  <circle
    class="pulse"
    class:watched={d.watched}
    r={d.watched ? 6 : 3.6}
    cx={d.cx}
    cy={d.cy}
    fill={d.watched ? 'var(--warn)' : (pulseColor[d.kind] ?? 'var(--accent)')}
  />
{/each}
{/if}

<style>
  .pulse {
    filter: drop-shadow(0 0 3px currentColor);
  }
  .pulse.watched {
    filter: drop-shadow(0 0 6px var(--warn));
  }
</style>
