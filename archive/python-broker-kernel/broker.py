class Broker:
    def __init__(self):
        self._topics = {}

    def subscribe(self, topic, handler):
        handlers = self._topics.setdefault(topic, [])
        if handler not in handlers:
            handlers.append(handler)

    def unsubscribe(self, topic, handler):
        handlers = self._topics.get(topic, [])
        if handler in handlers:
            handlers.remove(handler)

    def publish(self, topic, message):
        handlers = self._topics.get(topic, [])
        delivered = 0
        for handler in handlers:
            try:
                handler(message)
                delivered += 1
            except Exception:
                pass
        return delivered
