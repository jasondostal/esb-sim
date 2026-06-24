from broker import Broker


def make_raiser(exc):
    def raise_on(_msg):
        raise exc
    return raise_on


def test_delivers_to_exact_topic_only():
    b = Broker()
    received = []
    b.subscribe("a", lambda msg: received.append(("a", msg)))
    b.subscribe("b", lambda msg: received.append(("b", msg)))

    assert b.publish("a", "hello") == 1
    assert received == [("a", "hello")]

    received.clear()
    assert b.publish("b", "world") == 1
    assert received == [("b", "world")]


def test_multiple_handlers_receive_in_subscription_order():
    b = Broker()
    received = []
    b.subscribe("t", lambda msg: received.append("h1:" + msg))
    b.subscribe("t", lambda msg: received.append("h2:" + msg))

    assert b.publish("t", "x") == 2
    assert received == ["h1:x", "h2:x"]


def test_unsubscribe_stops_delivery():
    b = Broker()
    received = []
    handler = lambda msg: received.append(msg)
    b.subscribe("t", handler)

    assert b.publish("t", "before") == 1
    assert received == ["before"]

    b.unsubscribe("t", handler)
    assert b.publish("t", "after") == 0
    assert received == ["before"]


def test_unsubscribed_unknown_handler_or_topic_is_silent():
    b = Broker()
    handler = lambda msg: None
    b.unsubscribe("t", handler)
    b.unsubscribe("missing-topic", handler)

    assert b.publish("t", "ignored") == 0


def test_handler_isolation_exceptions_swallowed_return_count():
    b = Broker()
    received = []
    good1 = lambda msg: received.append(msg)
    good2 = lambda msg: received.append(msg)
    bad = make_raiser(RuntimeError("boom"))
    b.subscribe("t", good1)
    b.subscribe("t", bad)
    b.subscribe("t", good2)

    assert b.publish("t", "msg") == 2
    assert received == ["msg", "msg"]
    assert b.publish("missing", "msg") == 0


def test_return_count_excludes_failed_handlers():
    b = Broker()
    bad = make_raiser(ValueError("nope"))
    b.subscribe("t", bad)
    b.subscribe("t", lambda msg: None)

    assert b.publish("t", "msg") == 1
