<script lang="ts">
  import {
    SvelteFlow,
    Background,
    Controls,
    MiniMap,
    MarkerType,
    type Node,
    type Edge,
  } from '@xyflow/svelte';
  import '@xyflow/svelte/dist/style.css';
  import { sim } from '../sim.svelte';
  import SystemNode from './SystemNode.svelte';
  import ChannelNode from './ChannelNode.svelte';
  import FlowEdge from './FlowEdge.svelte';

  const nodeTypes = { system: SystemNode, channel: ChannelNode } as any;
  const edgeTypes = { flow: FlowEdge } as any;

  let nodes = $state.raw<Node[]>([]);
  let edges = $state.raw<Edge[]>([]);

  // Rebuild nodes only when the set of nodes changes (not on every param edit),
  // so dragged positions survive. Positions come from the model.
  const nodesKey = $derived(
    [
      ...sim.model.systems.map((s) => `S${s.id}`),
      ...sim.model.channels.map((c) => `C${c.id}:${c.resourceType}`),
    ].join('|'),
  );

  // Edges depend only on the topology (FlowEdge reads highlight/pulses live).
  const edgesKey = $derived.by(() => {
    const conn = sim.model.systems
      .flatMap((s) => [
        ...s.produces.map((p) => `${p.id}>${p.channelId}`),
        ...s.consumes.map((c) => `${c.channelId}>${c.id}`),
        ...(s.reactions ?? []).map((r) => `${r.id}:${s.id}>${r.emitChannelId}`),
      ])
      .join('|');
    const routes = sim.model.channels.map((c) => `${c.parentId ?? ''}>${c.id}>${c.endpoint ?? ''}>${c.backend ?? ''}`).join('|');
    return `${conn}#${routes}`;
  });

  $effect(() => {
    nodesKey; // dependency
    const next: Node[] = [];
    let i = 0;
    for (const s of sim.model.systems) {
      next.push({
        id: s.id,
        type: 'system',
        position: s.position ?? { x: 60, y: 80 + i * 90 },
        data: {},
      });
      i++;
    }
    let j = 0;
    for (const c of sim.model.channels) {
      next.push({
        id: c.id,
        type: 'channel',
        position: c.position ?? { x: 420, y: 80 + j * 90 },
        data: {},
      });
      j++;
    }
    nodes = next;
  });

  $effect(() => {
    edgesKey; // dependency
    const next: Edge[] = [];
    const edge = (id: string, source: string, target: string, role: string, color: string): Edge => ({
      id,
      source,
      target,
      type: 'flow',
      data: { role },
      markerEnd: { type: MarkerType.ArrowClosed, color },
    });
    for (const s of sim.model.systems) {
      for (const p of s.produces)
        next.push(edge(`e:prod:${p.id}`, s.id, p.channelId, 'produce', 'var(--produce)'));
      for (const c of s.consumes)
        next.push(edge(`e:cons:${c.id}`, c.channelId, s.id, 'consume', 'var(--consume)'));
      for (const r of s.reactions ?? [])
        next.push(edge(`e:react:${r.id}`, s.id, r.emitChannelId, 'react', 'var(--topic)'));
    }
    // topic -> subscription routing edges; EG subscription -> endpoint push edges
    const nodeIds = new Set([...sim.model.systems.map((s) => s.id), ...sim.model.channels.map((c) => c.id)]);
    for (const c of sim.model.channels) {
      if (c.parentId) next.push(edge(`e:route:${c.id}`, c.parentId, c.id, 'route', 'var(--topic)'));
      if (c.endpoint && nodeIds.has(c.endpoint)) next.push(edge(`e:push:${c.id}`, c.id, c.endpoint, 'consume', 'var(--consume)'));
      if (c.backend && nodeIds.has(c.backend)) next.push(edge(`e:backend:${c.id}`, c.id, c.backend, 'consume', 'var(--accent)'));
    }
    edges = next;
  });

  function onnodedragstop() {
    const positions: Record<string, { x: number; y: number }> = {};
    for (const n of nodes) positions[n.id] = { x: n.position.x, y: n.position.y };
    sim.syncPositions(positions);
  }
</script>

<div class="canvas">
  <SvelteFlow
    bind:nodes
    bind:edges
    {nodeTypes}
    {edgeTypes}
    fitView
    minZoom={0.2}
    deleteKey={null}
    onconnect={(c) => sim.connect(c.source, c.target)}
    onnodedragstop={onnodedragstop}
    onpaneclick={() => {
      sim.selectNode(null);
      sim.selectMessageType(null);
    }}
  >
    <Background bgColor="var(--bg-0)" patternColor="var(--border)" gap={22} />
    <Controls showLock={false} />
    <MiniMap
      pannable
      zoomable
      maskColor="oklch(18% 0.012 264 / 0.7)"
      nodeColor="var(--bg-3)"
    />
  </SvelteFlow>
</div>

<style>
  .canvas {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 100%;
  }
  :global(.svelte-flow__minimap) {
    background: var(--bg-1);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
</style>
