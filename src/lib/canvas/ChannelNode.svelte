<script lang="ts">
  import { Handle, Position, type NodeProps } from '@xyflow/svelte';
  import { sim } from '../sim.svelte';
  import { resourceTypeLabel, isTopicResource, type ResourceType } from '../engine/model';

  let { id }: NodeProps = $props();

  const channel = $derived(sim.model.channels.find((c) => c.id === id));
  const stats = $derived.by(() => {
    sim.frame;
    return sim.engine.channelStats(id);
  });

  const rt = $derived<ResourceType>(channel?.resourceType ?? 'sb-queue');
  const isTopic = $derived(isTopicResource(rt));
  const isApim = $derived(rt === 'apim');
  const apim = $derived.by(() => { sim.frame; return sim.engine.apimStats(id); });
  // a CSS-safe class for the resource family
  const fam = $derived(
    rt === 'apim' ? 'apim'
    : rt.startsWith('sb-sub') || rt.startsWith('eg-sub') ? 'sub'
    : isTopic ? 'topic'
    : rt.includes('hub') ? 'hub'
    : 'queue',
  );
  const hot = $derived(!isTopic && stats.depth > 20);
  const dimmed = $derived(sim.highlight ? !sim.highlight.channels.has(id) : false);
  const selected = $derived(sim.selectedNodeId === id);
  const health = $derived(sim.healthByNode.get(id) ?? 'ok');
  const ping = $derived(sim.pinged.get(id));
  const filterLabel = $derived.by(() => {
    const f = channel?.filter;
    if (!f || f.kind === 'all') return null;
    const parts: string[] = [];
    if (f.subject) parts.push(f.subject);
    if (f.properties) for (const [k, v] of Object.entries(f.properties)) parts.push(`${k}=${v}`);
    return parts.join(' · ');
  });

  const glyph: Record<string, string> = {
    'sb-queue': '▤', 'sb-topic': '⛓', 'sb-subscription': '⤳',
    'storage-queue': '▦', 'eg-topic': '◈', 'eg-subscription': '⤳',
    'event-hub': '≣', 'event-hub-consumer-group': '◷', 'apim': '⇄',
  };
</script>

<div
  class="node channel {fam}"
  class:dimmed
  class:selected
  class:hot
  class:h-red={health === 'red'}
  class:h-amber={health === 'amber'}
  role="button"
  tabindex="0"
  onclick={(e) => { e.stopPropagation(); sim.selectNode(id); }}
  onkeydown={(e) => e.key === 'Enter' && sim.selectNode(id)}
>
  <Handle type="target" position={Position.Left} />
  {#key ping}{#if ping}<span class="ping-ring"></span>{/if}{/key}
  <div class="head">
    <span class="glyph">{glyph[rt] ?? '▢'}</span>
    <span class="title mono">{channel?.name ?? id}</span>
  </div>
  <div class="rtype faint">{resourceTypeLabel(rt)}</div>
  {#if filterLabel}<div class="filter-badge mono" title="subscription filter">⛛ {filterLabel}</div>{/if}
  {#if isApim}
    <div class="depth mono">{apim.requests}</div>
    <div class="sub mono faint">
      <span class="ok-c">✓{apim.success}</span>{#if apim.errors > 0} · <span class="dlq-c">5xx {apim.errors}</span>{/if}{#if apim.timeouts > 0} · <span class="dlq-c">⏱ {apim.timeouts}</span>{/if}
    </div>
  {:else if !isTopic}
    <div class="depth mono" class:warn={hot}>{stats.depth}</div>
    <div class="sub mono faint">
      in {stats.enqueued} · out {stats.consumed}{#if stats.dlqDepth > 0} · <span class="dlq-c">DLQ {stats.dlqDepth}</span>{/if}
    </div>
  {:else}
    <div class="sub mono faint">{rt === 'event-hub' ? 'streams to groups' : 'routes by filter'}</div>
  {/if}
  <Handle type="source" position={Position.Right} />
</div>

<style>
  .node {
    position: relative;
    min-width: 130px;
    padding: 8px 11px;
    background: var(--bg-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    text-align: center;
    transition: opacity 0.15s, border-color 0.12s, box-shadow 0.12s;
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
  .channel.queue { border-color: var(--queue); }
  .channel.topic { border-color: var(--topic); }
  .channel.sub { border-color: var(--consume); border-style: dashed; }
  .channel.hub { border-color: var(--produce); }
  .channel.apim { border-color: var(--accent); }
  .apim .glyph { color: var(--accent); }
  .ok-c { color: var(--produce); }
  .dimmed { opacity: 0.28; }
  .selected { box-shadow: 0 0 0 1px var(--accent); border-color: var(--accent); }
  .hot { box-shadow: 0 0 14px oklch(80% 0.16 85 / 0.35); }
  .h-amber { box-shadow: 0 0 14px oklch(80% 0.16 85 / 0.45); border-color: var(--warn); }
  .h-red { box-shadow: 0 0 16px oklch(66% 0.2 25 / 0.55); border-color: var(--danger); }
  .head { display: flex; align-items: center; justify-content: center; gap: 6px; }
  .glyph { opacity: 0.85; }
  .queue .glyph { color: var(--queue); }
  .topic .glyph { color: var(--topic); }
  .sub .glyph { color: var(--consume); }
  .hub .glyph { color: var(--produce); }
  .title { font-size: 12px; color: var(--text); }
  .rtype { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.04em; }
  .filter-badge { font-size: 9px; color: var(--consume); margin-top: 1px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .depth { font-size: 22px; font-weight: 600; line-height: 1.1; margin-top: 1px; }
  .depth.warn { color: var(--warn); }
  .dlq-c { color: var(--danger); }
  .sub { font-size: 10.5px; margin-top: 1px; }
</style>
