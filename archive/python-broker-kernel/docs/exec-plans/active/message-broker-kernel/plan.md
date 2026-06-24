# Plan: message-broker-kernel

## Goal
A tiny in-memory publish/subscribe message broker — the routing kernel a larger
ESB simulator will sit on. Pure Python, no deps, fully unit-tested.

## Scope (in)
- A `Broker` class in `broker.py`.

## Out of scope
- Networking, persistence, async, wildcards/topic patterns, the web UI. Kernel only.

## Approach
Single class holding `topic -> list[handler]`. Synchronous delivery.

## Acceptance criteria
1. `subscribe(topic, handler)` and `publish(topic, message)` deliver the message to
   every handler subscribed to that EXACT topic, and to no handler of any other topic.
2. Multiple handlers may subscribe to the same topic; all receive each message in
   subscription order.
3. `unsubscribe(topic, handler)` stops further delivery to that handler.
4. Handler isolation: if one handler raises, the remaining handlers for that topic
   STILL receive the message. The raised exception(s) must not propagate out of publish.
5. `publish` returns the number of handlers it successfully delivered to.
6. A pytest suite in `test_broker.py` covers criteria 1-5, and `python3 -m pytest -q`
   is fully green.

## Test & acceptance
`python3 -m pytest -q` green, every criterion above demonstrably covered by a test.
