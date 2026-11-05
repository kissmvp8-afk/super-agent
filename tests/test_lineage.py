import multiprocessing
import os
import sqlite3
from pathlib import Path
import tempfile
import unittest

from super_agent.lineage import (
    MAX_HOPS, DuplicateEvent, EventConflict, LineageError, LineageLedger,
)


def race_create(path, queue):
    try:
        ledger = LineageLedger(path)
        ledger.create_child(event_id="raced", parent_event_id="root",
                            destination="worker", payload={"x": 1})
        queue.put("created")
    except DuplicateEvent:
        queue.put("duplicate")
    except Exception as exc:
        queue.put(type(exc).__name__)


def race_claim(path, queue):
    try:
        queue.put(("claimed", LineageLedger(path).claim_delivery("raced")))
    except LineageError:
        queue.put(("refused", None))


def claim_then_crash(path):
    LineageLedger(path).claim_delivery("child")
    os._exit(0)


class LineageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "lineage.sqlite3"
        self.ledger = LineageLedger(self.path, allow_root_creation=True)
        self.root = self.ledger.create_root(event_id="root", payload={"work": "task"},
                                            authorized=True, authorization_evidence="trusted-request:1")

    def child(self, event="child", parent="root", **patch):
        return self.ledger.create_child(**{**dict(event_id=event, parent_event_id=parent,
                                                  destination="worker", payload={"x": 1}), **patch})

    def accept(self, event):
        nonce = self.ledger.claim_delivery(event)
        return self.ledger.record_outcome(event, nonce=nonce, status="accepted")

    def test_eight_causal_edges_survive_restart(self):
        parent = "root"
        for depth in range(1, MAX_HOPS + 1):
            self.ledger = LineageLedger(self.path)
            child = self.child(str(depth), parent)
            self.assertEqual(child.depth, depth)
            self.assertEqual(child.root_event_id, "root")
            self.assertEqual(child.chain_id, self.root.chain_id)
            self.accept(child.event_id)
            self.ledger.reconcile(child.event_id, status="completed",
                                  evidence=f"verified-execution:{child.event_id}")
            parent = child.event_id
        with self.assertRaisesRegex(LineageError, "MAX_HOPS"):
            self.child("ninth", parent)
        self.assertEqual(LineageLedger(self.path).get("8").depth, 8)

    def test_fanout_is_not_model_or_edge_count_limit(self):
        for index in range(12):
            self.assertEqual(self.child(str(index)).depth, 1)
            self.accept(str(index))

    def test_roots_require_trusted_writer_and_explicit_authorization(self):
        with self.assertRaises(LineageError):
            LineageLedger(self.path).create_root(event_id="other", payload={}, authorized=True,
                                                authorization_evidence="request")
        for authorization in (False, 1, "yes"):
            with self.assertRaises(LineageError):
                self.ledger.create_root(event_id="other", payload={}, authorized=authorization,
                                        authorization_evidence="request")
        with self.assertRaises(LineageError):
            self.ledger.create_root(event_id="other", payload={}, authorized=True,
                                    authorization_evidence="")
        self.child()
        with self.assertRaises(EventConflict):
            self.ledger.create_root(event_id="child", payload={"x": 1}, authorized=True,
                                    authorization_evidence="pretend root")

    def test_caller_cannot_supply_depth_chain_or_hops(self):
        for key in ("depth", "hop_count", "chain_id", "root_event_id"):
            with self.subTest(key=key), self.assertRaises(TypeError):
                self.child(**{key: 0})

    def test_identity_and_canonical_payload_are_durable(self):
        child = self.child(payload={"a": 1, "b": 2})
        self.assertEqual(len(child.payload_sha256), 64)
        self.ledger = LineageLedger(self.path)
        with self.assertRaises(DuplicateEvent):
            self.child(payload={"b": 2, "a": 1})
        for patch in ({"payload": {"a": 2}}, {"destination": "other"}, {"parent_event_id": "missing"}):
            with self.assertRaises(EventConflict):
                self.child(**patch)

    def test_claim_survives_crash_and_requires_reconciliation(self):
        self.child()
        self.child("sibling")
        self.ledger.claim_delivery("child")
        self.ledger = LineageLedger(self.path)
        for action in (lambda: self.ledger.claim_delivery("child"),
                       lambda: self.ledger.claim_delivery("sibling"),
                       lambda: self.child("next")):
            with self.assertRaises(LineageError):
                action()
        with self.assertRaises(LineageError):
            self.ledger.reconcile("child", status="accepted", evidence="")
        result = self.ledger.reconcile("child", status="accepted", evidence="verified-hub-event:child")
        self.assertFalse(result.completed)
        with self.assertRaises(LineageError):
            self.child("next", "child")
        self.ledger.reconcile("child", status="completed", evidence="verified-execution:child")
        self.assertEqual(self.child("next", "child").depth, 2)
        with self.assertRaises(LineageError):
            self.ledger.claim_delivery("child")

    def test_nonce_and_uncertain_outcome(self):
        self.child()
        nonce = self.ledger.claim_delivery("child")
        with self.assertRaises(LineageError):
            self.ledger.record_outcome("child", nonce="wrong", status="accepted")
        with self.assertRaises(LineageError):
            self.ledger.record_outcome("child", nonce=nonce, status="completed")
        self.assertEqual(self.ledger.get("child").status, "claimed")
        self.ledger.record_outcome("child", nonce=nonce, status="uncertain")
        with self.assertRaises(LineageError):
            self.child("next", "child")
        with self.assertRaises(LineageError):
            self.ledger.record_outcome("child", nonce=nonce, status="accepted")
        self.ledger.reconcile("child", status="error", evidence="verified-no-delivery:child")
        with self.assertRaises(LineageError):
            self.ledger.claim_delivery("child")
        with self.assertRaises(LineageError):
            self.child("next", "child")
        self.assertEqual(self.ledger.get("child").depth, 1)

    def test_accepted_not_completed_and_later_evidence(self):
        self.child()
        self.assertFalse(self.accept("child").completed)
        result = self.ledger.reconcile("child", status="completed", evidence="verified-execution:child")
        self.assertTrue(result.completed)
        with self.assertRaises(LineageError):
            self.ledger.reconcile("child", status="accepted", evidence="stale")

    def test_delivery_status_cannot_authorize_causal_continuation(self):
        for status in ("accepted", "queued", "running", "duplicate", "error"):
            event = f"event-{status}"
            self.child(event)
            nonce = self.ledger.claim_delivery(event)
            self.ledger.record_outcome(event, nonce=nonce, status=status,
                                       evidence="delivery evidence is not execution evidence")
            with self.subTest(status=status), self.assertRaises(LineageError):
                self.child(f"next-{status}", event)

    def test_claim_rechecks_parent_for_preexisting_pending_child(self):
        self.child()
        self.accept("child")
        self.ledger.reconcile("child", status="completed", evidence="verified-execution:child")
        self.child("next", "child")
        # Simulate an older database with a pending child under a now-failed
        # parent. Current public API cannot create this transition.
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE lineage_events SET status='error' WHERE event_id='child'")
        with self.assertRaises(LineageError):
            self.ledger.claim_delivery("next")
        self.assertEqual(self.ledger.get("next").status, "pending")

    def test_unconfirmed_parent_and_bad_payload_refused(self):
        self.child()
        with self.assertRaises(LineageError):
            self.child("next", "child")
        for payload in ({"bad": float("nan")}, {"bad": object()}, {1: "coerced"}, {"nested": {1: 2}}):
            with self.subTest(payload=payload), self.assertRaises(LineageError):
                self.child("bad", payload=payload)
        with self.assertRaises(LineageError):
            LineageLedger(":memory:")

    def test_abrupt_process_exit_keeps_quarantine(self):
        self.child()
        process = multiprocessing.get_context("spawn").Process(
            target=claim_then_crash, args=(str(self.path),))
        process.start()
        process.join(timeout=20)
        self.assertEqual(process.exitcode, 0)
        restarted = LineageLedger(self.path)
        self.assertEqual(restarted.get("child").status, "claimed")
        with self.assertRaises(LineageError):
            restarted.claim_delivery("child")
        with self.assertRaises(LineageError):
            restarted.create_child(event_id="new", parent_event_id="root",
                                   destination="worker", payload={})
        restarted.reconcile("child", status="accepted", evidence="verified-remote-event:child")
        self.assertEqual(restarted.get("child").depth, 1)

    def test_multiprocess_unique_edge_and_delivery_claim(self):
        ctx = multiprocessing.get_context("spawn")
        queue = ctx.Queue()
        self.addCleanup(queue.close)
        processes = [ctx.Process(target=race_create, args=(str(self.path), queue)) for _ in range(6)]
        for process in processes:
            process.start()
        outcomes = [queue.get(timeout=20) for _ in processes]
        for process in processes:
            process.join(timeout=20)
            self.assertEqual(process.exitcode, 0)
        self.assertEqual(outcomes.count("created"), 1)
        self.assertEqual(outcomes.count("duplicate"), 5)
        processes = [ctx.Process(target=race_claim, args=(str(self.path), queue)) for _ in range(6)]
        for process in processes:
            process.start()
        outcomes = [queue.get(timeout=20) for _ in processes]
        for process in processes:
            process.join(timeout=20)
            self.assertEqual(process.exitcode, 0)
        self.assertEqual(sum(status == "claimed" for status, _ in outcomes), 1)
        self.assertEqual(sum(status == "refused" for status, _ in outcomes), 5)
        self.assertEqual(LineageLedger(self.path).get("raced").depth, 1)


if __name__ == "__main__":
    unittest.main()

class InvalidNonceTests(unittest.TestCase):
    def test_non_ascii_nonce_fails_cleanly(self):
        import tempfile
        from pathlib import Path
        from super_agent.lineage import LineageLedger,LineageError
        with tempfile.TemporaryDirectory() as d:
            ledger=LineageLedger(Path(d)/'db',allow_root_creation=True)
            ledger.create_root(event_id='root',payload={},authorized=True,authorization_evidence='authorized')
            ledger.create_child(event_id='child',parent_event_id='root',destination='review',payload={})
            ledger.claim_delivery('child')
            with self.assertRaises(LineageError):ledger.record_outcome('child',nonce='不合法',status='accepted')
            self.assertEqual(ledger.get('child').status,'claimed')
