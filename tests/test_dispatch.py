import tempfile
import unittest
from pathlib import Path

from super_agent.autoloop import AdapterError
from super_agent.autoloop_http import HubEventReceipt
from super_agent.dispatch import DispatchError, DurableEventDispatcher
from super_agent.lineage import DuplicateEvent, LineageError, LineageLedger


class Transport:
    def __init__(self, result=None):
        self.calls = []
        self.result = result if result is not None else HubEventReceipt(1, False, ('reviewer',))

    def submit_event(self, event):
        self.calls.append(dict(event))
        if isinstance(self.result, BaseException):
            raise self.result
        return self.result


class DurableDispatchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'lineage.db'
        self.ledger = LineageLedger(self.path, allow_root_creation=True)
        self.ledger.create_root(event_id='root', payload={}, authorized=True,
                                authorization_evidence='independent user task')
        self.transport = Transport()
        self.dispatch = DurableEventDispatcher(self.ledger, self.transport, enabled=True)

    def prepare(self, name='child', parent='root'):
        return self.dispatch.prepare(parent_event_id=parent,
                                     event={'id': name, 'type': 'review.request', 'detail': '原文\n保持不变'})

    def test_default_disabled(self):
        event = self.prepare()
        with self.assertRaises(DispatchError):
            DurableEventDispatcher(self.ledger, self.transport).submit(event)
        self.assertEqual(self.ledger.get('child').status, 'pending')
        self.assertEqual(self.transport.calls, [])

    def test_hops_derived_and_exact_payload_delivered(self):
        event = self.prepare()
        self.assertEqual(event['hops'], 1)
        self.dispatch.submit(event)
        self.assertEqual(self.transport.calls, [event])
        self.assertEqual(self.ledger.get('child').status, 'accepted')
        with self.assertRaises(LineageError):
            self.prepare('next', 'child')

    def test_caller_cannot_set_hops(self):
        with self.assertRaises(DispatchError):
            self.dispatch.prepare(parent_event_id='root', event={'id': 'bad', 'type': 'review', 'hops': 0})
        self.assertEqual(self.transport.calls, [])

    def test_changed_payload_or_hops_not_sent(self):
        event = self.prepare()
        for change in ({'detail': '改写'}, {'hops': 0}):
            with self.subTest(change=change), self.assertRaises(DispatchError):
                self.dispatch.submit(dict(event, **change))
        self.assertEqual(self.ledger.get('child').status, 'pending')
        self.assertEqual(self.transport.calls, [])

    def test_repeated_prepare_and_submit_not_resent(self):
        event = self.prepare()
        with self.assertRaises(DuplicateEvent):
            self.prepare()
        self.dispatch.submit(event)
        with self.assertRaises(LineageError):
            self.dispatch.submit(event)
        self.assertEqual(len(self.transport.calls), 1)

    def test_pending_survives_restart(self):
        event = self.prepare()
        resumed = DurableEventDispatcher(LineageLedger(self.path), self.transport, enabled=True)
        resumed.submit(event)
        self.assertEqual(len(self.transport.calls), 1)

    def test_exception_quarantines_and_redacts(self):
        event = self.prepare()
        self.transport.result = TimeoutError('secret-token')
        with self.assertRaises(DispatchError) as result:
            self.dispatch.submit(event)
        self.assertNotIn('secret-token', str(result.exception))
        self.assertEqual(self.ledger.get('child').status, 'uncertain')
        resumed = DurableEventDispatcher(LineageLedger(self.path), self.transport, enabled=True)
        with self.assertRaises(LineageError):
            resumed.submit(event)
        self.assertEqual(len(self.transport.calls), 1)
        self.assertNotIn(b'secret-token', self.path.read_bytes())

    def test_process_interrupt_leaves_claimed(self):
        event = self.prepare()
        self.transport.result = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.dispatch.submit(event)
        self.assertEqual(LineageLedger(self.path).get('child').status, 'claimed')
        with self.assertRaises(LineageError):
            self.dispatch.submit(event)
        self.assertEqual(len(self.transport.calls), 1)

    def test_bad_receipt_quarantines(self):
        event = self.prepare()
        self.transport.result = {'accepted': True}
        with self.assertRaises(DispatchError):
            self.dispatch.submit(event)
        self.assertEqual(self.ledger.get('child').status, 'uncertain')

    def test_duplicate_receipt_is_not_execution(self):
        event = self.prepare()
        self.transport.result = HubEventReceipt(1, True, ())
        self.dispatch.submit(event)
        self.assertEqual(self.ledger.get('child').status, 'duplicate')
        with self.assertRaises(LineageError):
            self.prepare('next', 'child')

    def test_duplicate_requires_independent_completion_evidence(self):
        event = self.prepare()
        self.transport.result = HubEventReceipt(1, True, ())
        self.dispatch.submit(event)
        with self.assertRaises(LineageError):
            self.ledger.reconcile('child', status='completed', evidence='')
        self.assertEqual(self.ledger.get('child').status, 'duplicate')
        with self.assertRaises(LineageError):
            self.prepare('next', 'child')
        self.ledger.reconcile('child', status='completed', evidence='trusted verification of child execution')
        self.assertEqual(self.prepare('next', 'child')['hops'], 2)
        with self.assertRaises(LineageError):
            self.dispatch.submit(event)
        self.assertEqual(len(self.transport.calls), 1)

    def test_remote_accepted_local_record_failure_never_resends(self):
        from unittest.mock import patch
        event = self.prepare()
        with patch.object(self.ledger, 'record_outcome', side_effect=OSError('disk failure')):
            with self.assertRaises(OSError):
                self.dispatch.submit(event)
        resumed = DurableEventDispatcher(LineageLedger(self.path), self.transport, enabled=True)
        self.assertEqual(resumed.ledger.get('child').status, 'claimed')
        with self.assertRaises(LineageError):
            resumed.submit(event)
        self.assertEqual(len(self.transport.calls), 1)

    def test_http_transport_composition_fails_closed(self):
        from super_agent.autoloop_http import EventsHTTPTransport
        from tests.test_autoloop_http import FakeOpener
        cases = [(FakeOpener(), False), (FakeOpener(status=403), True),
                 (FakeOpener(data=b'not-json'), True)]
        for index, (opener, enabled) in enumerate(cases):
            with self.subTest(index=index):
                # Independent roots prevent one quarantined chain masking another.
                root = 'root-' + str(index)
                self.ledger.create_root(event_id=root, payload={}, authorized=True,
                                        authorization_evidence='separate test task')
                event = self.prepare('case-' + str(index), root)
                client = EventsHTTPTransport(token='fake-token', enabled=enabled, opener=opener)
                dispatcher = DurableEventDispatcher(self.ledger, client, enabled=True)
                with self.assertRaises(DispatchError):
                    dispatcher.submit(event)
                self.assertEqual(self.ledger.get(event['id']).status, 'uncertain')
                with self.assertRaises(LineageError):
                    dispatcher.submit(event)
                self.assertEqual(len(opener.calls), int(enabled))

    def test_receipt_limits_match_http_client(self):
        cases = [HubEventReceipt(9007199254740992, False, ()),
                 HubEventReceipt(1, False, ('x' * 201,))]
        for index, receipt in enumerate(cases):
            root = 'limits-' + str(index)
            self.ledger.create_root(event_id=root, payload={}, authorized=True,
                                    authorization_evidence='separate test task')
            event = self.prepare('limit-event-' + str(index), root)
            self.transport.result = receipt
            with self.assertRaises(DispatchError):
                self.dispatch.submit(event)
            self.assertEqual(self.ledger.get(event['id']).status, 'uncertain')

    def test_claim_committed_before_transport_is_called(self):
        event = self.prepare()
        test = self

        class CheckingTransport:
            def submit_event(self, wire):
                test.assertEqual(LineageLedger(test.path).get(wire['id']).status, 'claimed')
                return HubEventReceipt(1, False, ())

        self.dispatch.transport = CheckingTransport()
        self.dispatch.submit(event)
        self.assertEqual(self.ledger.get('child').status, 'accepted')

    def test_concurrent_submit_has_only_one_transport_call(self):
        from concurrent.futures import ThreadPoolExecutor
        event = self.prepare()

        def send(_):
            dispatcher = DurableEventDispatcher(LineageLedger(self.path), self.transport, enabled=True)
            try:
                dispatcher.submit(event)
                return 'sent'
            except LineageError:
                return 'refused'

        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(send, range(6)))
        self.assertEqual(results.count('sent'), 1)
        self.assertEqual(len(self.transport.calls), 1)

    def test_eight_hops_no_reset_after_restart(self):
        parent = 'root'
        for depth in range(1, 9):
            event = self.prepare(str(depth), parent)
            self.assertEqual(event['hops'], depth)
            self.dispatch.submit(event)
            self.ledger.reconcile(str(depth), status='completed', evidence='independently verified execution')
            self.dispatch = DurableEventDispatcher(LineageLedger(self.path), self.transport, enabled=True)
            parent = str(depth)
        with self.assertRaises((AdapterError, LineageError)):
            self.prepare('ninth', parent)
        self.assertEqual(len(self.transport.calls), 8)


if __name__ == '__main__':
    unittest.main()
