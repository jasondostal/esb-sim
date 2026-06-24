# esb·sim

A graphical, browser-based simulator for **event-driven / messaging architectures on Azure**. Draw a topology of producers, messaging resources, and consumers; run a deterministic discrete-event engine over it; fire a single event and watch it cascade through the system one hop at a time.

![esb·sim — the canvas running the Northwind scenario](docs/esbsim.png)

It models real Azure messaging services with their actual behaviours — Service Bus topics/subscriptions with filter rules and dead-lettering, Event Grid push delivery, Event Hubs consumer groups and partition ordering, Storage Queues, Functions, and APIM for the synchronous read-side — so you can reason about routing, fan-out, back-pressure, duplicates, ordering, and failure modes before wiring up anything for real. It also exports the Service Bus subset to the official Azure Service Bus emulator config.

## Why

It's a teaching and design tool for "smart endpoints, dumb pipes" event-driven integration. The same questions come up on every integration design — *Where does this message go? What happens if a consumer is down? Does ordering hold? Will this subscription filter match?* — and they're far easier to answer when you can see the messages move. The simulator makes a topology executable and the dataflow visible.

## Features

- **Live canvas** — drag-to-connect producers, channels, and consumers; edit rates, filters, payloads, and queue parameters in place and the running simulation re-tunes instantly.
- **Fire one & trace** — inject a single event and watch it travel edge-by-edge through the whole causal chain, with a step-by-step trace panel and source/landing node highlights.
- **Real Azure resource model** — each channel is a specific Azure resource type with its real semantics:
  - **Service Bus** — queues; topics → subscriptions routed by filter rules (correlation / SQL-lite over subject + application properties); sessions; TTL → dead-letter; duplicate detection; peek-lock at-least-once redelivery; auto-forward; per-entity dead-letter sub-queues.
  - **Event Grid** — push delivery to endpoints; event-subscription filters; retry then dead-letter to blob.
  - **Event Hubs** — consumer groups (independent readers); partition-key ordering.
  - **Storage Queues** — visibility/TTL drop semantics.
  - **Functions** — trigger → output reactions.
  - **APIM** — synchronous request/reply read-side over a backend, with timeouts and backend error rates.
- **Fault & health detection** — live alerts for unbounded backlog, capacity drops, dead-letter accumulation, dependency outage cascades, out-of-order processing, duplicate delivery, and APIM backend failure; nodes colour by health.
- **Named scenarios** — built-in topologies plus save/load of your own (localStorage).
- **ASB emulator export** — export the Service Bus subset to a `Config.json` for Microsoft's [Azure Service Bus emulator](https://learn.microsoft.com/azure/service-bus-messaging/test-locally-with-service-bus-emulator), so you can validate the modelled topology against the real broker.

## Built-in scenarios

- **Northwind (default)** — a credit-union-style Service Bus backbone: core banking events fan out by filter to CRM, card issuance, and a data lake; CRM reacts onto a second topic for email + DB; API invocations audit to SIEM and the lake.
- **Northwind on Azure (all services)** — a showcase spanning every modelled service. Its headline flow is end-to-end account opening: **API Gateway → `open-account` command (queue) → Core Banking reacts → `acct-created` event (topic) → fans out to CRM (→ welcome email), Audit Log, and the data lake.** Fire the gateway's `open-account` producer to watch the full cascade.
- **Account validation & exceptions** — account-opening validation with weighted outcomes and exception/correction handling.
- **Ordering hazard** — demonstrates out-of-order processing and how sessions / partition ordering fix it.

## How it works

The core is an **engine-first, deterministic, tick-based discrete-event simulator** decoupled from the UI:

- Each `tick(dt)` runs a fixed pipeline: `produce → expire TTL → auto-forward → push-deliver → consume → APIM → sample health`.
- A seeded PRNG makes every run reproducible.
- A **conservation invariant** — `born === consumed + discarded + inFlight` — is asserted across every feature and in the test suite, so messages can't silently vanish.
- The engine emits a stream of *transits* (one per hop); the UI absorbs them into animated dots and a causal trace, keyed by correlation id so a fired event stays "watched" through reactions and topic fan-out.

The UI is a [Svelte 5](https://svelte.dev) + [@xyflow/svelte](https://svelteflow.dev) canvas; the engine is plain TypeScript with no UI dependencies (and is what the tests exercise directly).

## Getting started

```bash
npm install
npm run dev      # http://localhost:5173  (add -- --host to serve on your LAN)
npm run build    # production build to dist/
npm test         # or: npx vitest run
```

Requires Node 18+.

## Project layout

```
src/
  App.svelte              top-level layout; starts the sim loop
  lib/
    engine/               the simulator — no UI dependencies
      engine.ts           tick pipeline, routing, faults, transits
      model.ts            the topology data model
      persistence.ts      (de)serialize + validate + lint
      asb-export.ts       Azure Service Bus emulator Config.json export
      *.test.ts           engine + scenario tests
    sim.svelte.ts         reactive controller binding engine <-> UI
    canvas/               nodes & edges (incl. animated flow dots)
    panels/               toolbar, inspector, trace, alerts
    scenarios/            built-in topologies
```

## Modelling limitations

It's a behavioural model, not a fidelity-perfect emulator. Currently out of scope:

- No real latency / processing-time distributions — APIM and peek-lock approximate timing via rates, not response-time curves.
- Event Hubs are modelled as consumer-group buffers, not a persisted log — no retention, replay, or offset semantics.
- Arrivals are smooth-rate, not bursty/Poisson — short spikes are under-reported.
- An Event Grid endpoint pointing at a topic/hub is held, not re-routed onward.

## Status

Personal project; APIs and scenarios may change. The validation oracle for the Service Bus subset is Microsoft's Service Bus emulator (via the ASB export).
