import unittest

from super_agent.autoloop import AutoLoopAdapter, AdapterError, TransportOutcomeUnknown


class FakeTransport:
    """Normalized local contract only, not a claimed real agent-autoloop server."""
    def __init__(self, **response):
        self.calls = []
        self.response = response

    def send(self, envelope):
        self.calls.append(envelope)
        return {**envelope, "status": "accepted", **self.response}


class AutoLoopTests(unittest.TestCase):
    def adapter(self, transport=None, **kwargs):
        return AutoLoopAdapter(transport or FakeTransport(), enabled=True,
                               allowed_destinations=("reviewer",), **kwargs)

    def send(self, adapter, **kwargs):
        return adapter.send(**{**dict(event_id="e1", trace_id="t1", destination="reviewer",
                                     payload={"text": "review this"}), **kwargs})

    def test_disabled_by_default(self):
        fake = FakeTransport()
        with self.assertRaises(AdapterError):
            self.send(AutoLoopAdapter(fake, allowed_destinations=("reviewer",)))
        self.assertEqual(fake.calls, [])

    def test_explicit_route_required(self):
        fake = FakeTransport()
        with self.assertRaises(AdapterError):
            self.send(self.adapter(fake), destination="unknown")
        self.assertEqual(fake.calls, [])

    def test_accepted_is_not_completed(self):
        receipt = self.send(self.adapter())
        self.assertEqual(receipt.status, "accepted")
        self.assertEqual(receipt.hop_count, 1)
        self.assertFalse(receipt.execution_verified)

    def test_errors_and_duplicates_preserved(self):
        for status in ("error", "duplicate"):
            receipt = self.send(self.adapter(FakeTransport(status=status, error={"code": "x"})))
            self.assertEqual(receipt.status, status)
            self.assertEqual(receipt.error, {"code": "x"})
            self.assertEqual(receipt.duplicate, status == "duplicate")

    def test_completed_requires_evidence_and_remains_unverified(self):
        with self.assertRaises(AdapterError):
            self.send(self.adapter(FakeTransport(status="completed")))
        receipt = self.send(self.adapter(FakeTransport(status="completed", evidence="run:123")))
        self.assertEqual(receipt.status, "completed")
        self.assertFalse(receipt.execution_verified)

    def test_no_hop_reset_or_overflow(self):
        adapter = self.adapter(max_hops=2)
        self.send(adapter)
        with self.assertRaises(AdapterError):
            self.send(adapter, event_id="e2", hop_count=0)
        self.send(adapter, event_id="e2", hop_count=1)
        with self.assertRaises(AdapterError):
            self.send(adapter, event_id="e3", hop_count=2)

    def test_upstream_hops_preserved(self):
        adapter = self.adapter(FakeTransport(hop_count=4))
        self.assertEqual(self.send(adapter).hop_count, 4)
        with self.assertRaises(AdapterError):
            self.send(adapter, event_id="e2", hop_count=1)

    def test_no_resend_same_event(self):
        fake = FakeTransport()
        adapter = self.adapter(fake)
        self.send(adapter)
        with self.assertRaises(AdapterError):
            self.send(adapter, trace_id="new-trace")
        self.assertEqual(len(fake.calls), 1)

    def test_transport_exception_is_unknown_not_success(self):
        class Broken:
            def send(self, envelope):
                raise OSError("connection lost")
        adapter = self.adapter(Broken())
        with self.assertRaises(TransportOutcomeUnknown):
            self.send(adapter)
        with self.assertRaises(AdapterError):
            self.send(adapter, hop_count=1)
        with self.assertRaises(AdapterError):
            self.send(adapter, event_id="e2")

    def test_reject_malformed_or_conflicting_response(self):
        for patch in ({"event_id": "other"}, {"trace_id": "other"},
                      {"destination": "other"}, {"max_hops": 100},
                      {"hop_count": 0}, {"hop_count": 100}, {"hop_count": True},
                      {"status": None}, {"status": "error"},
                      {"error": "failed"}, {"status": "duplicate", "duplicate": False}):
            with self.subTest(patch=patch), self.assertRaises(AdapterError):
                self.send(self.adapter(FakeTransport(**patch)))

    def test_malformed_response_does_not_release_hop(self):
        adapter = self.adapter(FakeTransport(status="nonsense"))
        with self.assertRaises(AdapterError):
            self.send(adapter)
        with self.assertRaises(AdapterError):
            self.send(adapter, event_id="e2")

    def test_uncertain_trace_cannot_continue_with_guessed_hop(self):
        adapter = self.adapter(FakeTransport(status="nonsense"))
        with self.assertRaises(AdapterError):
            self.send(adapter)
        with self.assertRaises(AdapterError):
            self.send(adapter, event_id="e2", hop_count=7)

    def test_bad_input_not_dispatched(self):
        for patch in ({"hop_count": True}, {"hop_count": -1}, {"event_id": ""},
                      {"payload": {"value": float("nan")}}, {"payload": {"value": object()}}):
            fake = FakeTransport()
            with self.subTest(patch=patch), self.assertRaises(AdapterError):
                self.send(self.adapter(fake), **patch)
            self.assertEqual(fake.calls, [])


if __name__ == "__main__":
    unittest.main()
