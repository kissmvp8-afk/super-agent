import copy
import json
import queue
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock
import test_attachment_event
import test_planning_assets
from task_receiver import TaskReceiver, ReceiptRejected
from attachment_event import InvalidAttachment
from receipt_audit import event_metadata, utc
from receipt_ingress import admit_authenticated_event, reject_at_ingress
from task_assets_controller import advance_exact_request
from super_agent.asset_quarantine import AssetError


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        fixture = test_attachment_event.EventTests()
        fixture.setUp()
        self.owner, self.event = fixture.owner, copy.deepcopy(fixture.event)
        self.event['header']['create_time'] = '99000'
        self.now, self.calls, self.lines = 100, 0, []
        self.r = self.open()
        self.addCleanup(lambda: self.r.close())

    def download(self, ref, *, max_bytes):
        self.calls += 1
        yield b'\x89PNG\r\n\x1a\nsynthetic-private-body'

    def open(self):
        return TaskReceiver(self.root, self.owner, self.download,
                            clock=lambda: self.now, audit_sink=self.lines.append)

    def request(self, request_id='r', expires=200):
        self.r.q.request(request_id, task_id='task', source=self.r.source,
                         media_type='image/png', max_bytes=64, expires=expires)
        self.r.select_trusted_request(request_id)

    def receive(self):
        return self.r.receive_authenticated_sdk(self.event, enabled=True)

    def count(self, table):
        return self.r.db.execute('SELECT count(*) FROM ' + table).fetchone()[0]

    def test_expiry_has_time_reason_and_correlation_without_download(self):
        self.request()
        self.now = 200
        with self.assertRaises(ReceiptRejected):
            self.receive()
        result = self.r.audit.recent()[0]
        self.assertEqual(result['reason'], 'request_expired')
        self.assertEqual(result['event_created_at'], '1970-01-01T00:01:39.000Z')
        self.assertEqual(result['observed_at'], result['request_expires_at'])
        self.assertEqual(result['event_ref'], self.r.audit.tag('event', self.event['header']['event_id']))
        self.assertEqual(result['request_ref'], self.r.audit.tag('request', 'r'))
        self.assertFalse(result['download_attempt_recorded'])
        self.assertEqual((self.calls, self.count('asset_download_attempt'), self.count('assets')), (0, 0, 0))
        self.assertEqual(self.r.request_status('r')['state'], 'request_expired')

    def test_logs_omit_identifiers_body_filename_keys_and_exception(self):
        self.event['header']['event_id'] = 'secret-event-id'
        self.event['event']['message']['message_id'] = 'secret-message-id'
        self.event['event']['message']['content'] = '{"image_key":"img_secret-resource-key"}'
        self.request()
        def fail(*args, **kwargs):
            raise OSError('private-url token=secret-bearer-token private-filename')
        self.r.download = fail
        with self.assertRaises(OSError):
            self.receive()
        audit_text = '\n'.join(self.lines) + json.dumps(self.r.audit.recent())
        for value in ('secret-event-id', 'secret-message-id', 'secret-resource-key',
                      'private-url', 'secret-bearer-token', 'private-filename', 'synthetic-private-body'):
            self.assertNotIn(value, audit_text)
        self.assertEqual(self.r.last_receipt['reason'], 'download_or_quarantine_failed')
        self.assertTrue(self.r.last_receipt['download_attempt_recorded'])

    def test_correlation_persists_after_reopen_but_not_across_stores(self):
        tag = self.r.audit.tag('event', 'same-event')
        self.r.close()
        self.r = self.open()
        self.assertEqual(self.r.audit.tag('event', 'same-event'), tag)
        with tempfile.TemporaryDirectory() as other:
            receiver = TaskReceiver(Path(other), self.owner, self.download, clock=lambda: self.now)
            try:
                self.assertNotEqual(receiver.audit.tag('event', 'same-event'), tag)
            finally:
                receiver.close()
        self.assertNotEqual(self.r.audit.tag('message', 'same-event'), tag)

    def test_old_event_timestamp_never_bypasses_expiry(self):
        self.request()
        self.now = 201
        with self.assertRaises(ReceiptRejected):
            self.r.receive_authenticated_sdk(self.event, enabled=True, received_at=199)
        self.assertEqual(self.calls, 0)
        self.assertEqual(self.r.last_receipt['received_at'], utc(199))
        self.assertEqual(self.r.last_receipt['reason'], 'request_expired')

    def test_resource_failure_is_not_mislabeled_malformed_event(self):
        self.request()
        self.r.download = Mock(side_effect=InvalidAttachment('resource response rejected'))
        with self.assertRaises(InvalidAttachment):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'resource_response_rejected')
        self.assertTrue(self.r.last_receipt['download_attempt_recorded'])
        self.assertEqual(self.count('assets'), 0)

    def test_signature_mismatch_is_explicit(self):
        self.request()
        self.r.download = Mock(return_value=iter([b'private-not-an-image']))
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'content_signature_mismatch')
        self.assertNotIn('private-not-an-image', '\n'.join(self.lines))
        self.assertEqual(self.count('assets'), 0)

    def test_no_request_distinct_from_expired(self):
        with self.assertRaises(ReceiptRejected):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'request_not_selected')
        self.assertIsNone(self.r.last_receipt['request_ref'])

    def test_cancelled_distinct_from_expired(self):
        self.request()
        self.r.q.cancel('r')
        with self.assertRaises(ReceiptRejected):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'request_cancelled')
        self.assertEqual(self.calls, 0)

    def test_type_mismatch_distinct(self):
        self.r.q.request('r', task_id='task', source=self.r.source,
                         media_type='application/pdf', max_bytes=64, expires=200)
        self.r.select_trusted_request('r')
        with self.assertRaises(ReceiptRejected):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'requested_type_mismatch')
        self.assertEqual(self.calls, 0)

    def test_success_and_duplicate_receipts_correlate_and_never_redownload(self):
        self.request()
        original = self.receive()
        first = self.r.last_receipt
        self.now = 201
        self.assertEqual(original, self.receive())
        last = self.r.last_receipt
        self.assertEqual(first['event_ref'], last['event_ref'])
        self.assertEqual(first['asset_ref'], last['asset_ref'])
        self.assertEqual(first['reason'], 'accepted')
        self.assertEqual(last['reason'], 'duplicate_verified')
        self.assertFalse(last['download_attempt_recorded'])
        self.assertEqual(self.calls, 1)
        self.assertEqual(self.r.request_status('r')['state'], 'quarantined')

    def test_expiry_during_stream_never_claims_stored(self):
        self.request()
        def slow(ref, *, max_bytes):
            self.calls += 1
            yield b'\x89PNG\r\n\x1a\n'
            self.now = 201
            yield b'late'
        self.r.download = slow
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'request_expired')
        self.assertTrue(self.r.last_receipt['download_attempt_recorded'])
        self.assertEqual(self.count('assets'), 0)
        self.assertEqual(self.r.request_status('r')['state'], 'download_outcome_unresolved')
        self.assertEqual(list(self.root.glob('*.quarantine')), [])
        with self.assertRaises(AssetError):
            self.r.retire_expired_unattempted('r')
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.calls, 1)

    def test_expiry_after_final_chunk_before_commit_never_claims_stored(self):
        self.request()
        def slow(ref, *, max_bytes):
            self.calls += 1
            yield b'\x89PNG\r\n\x1a\n'
            self.now = 201
        self.r.download = slow
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.count('assets'), 0)
        self.assertEqual(self.r.last_receipt['reason'], 'request_expired')
        self.assertFalse(self.r.last_receipt['available_for_execution'])

    def test_expired_unattempted_retirement_requires_expiry_and_preserves_history(self):
        self.request()
        with self.assertRaises(AssetError):
            self.r.retire_expired_unattempted('r')
        self.now = 201
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.r.retire_expired_unattempted('r')['state'], 'request_cancelled')
        self.assertEqual(self.count('requests'), 1)
        self.assertEqual(self.count('asset_receipt_audit'), 1)
        self.assertEqual(self.count('asset_download_attempt'), 0)
        # Synthetic new authorization; neither mutate the old expiry nor replay
        # the rejected real attachment. New event/new request only.
        self.request('new', expires=300)
        self.event['header']['event_id'] = 'new-event'
        self.event['event']['message']['message_id'] = 'new-message'
        self.event['event']['message']['content'] = '{"image_key":"img_new"}'
        self.assertEqual(self.receive()['request_id'], 'new')
        self.assertEqual(self.r.db.execute("SELECT expires FROM requests WHERE request_id='r'").fetchone()[0], 200)
        self.assertEqual(self.calls, 1)

    def test_rejected_old_message_cannot_be_rebound_after_recovery(self):
        self.request()
        self.now = 201
        with self.assertRaises(AssetError):
            self.receive()
        self.r.retire_expired_unattempted('r')
        self.request('new', expires=300)
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'event_bound_elsewhere')
        self.assertEqual(self.calls, 0)
        self.assertEqual(self.count('assets'), 0)

    def test_unsolicited_message_is_not_later_rebound(self):
        with self.assertRaises(AssetError):
            self.receive()
        self.request()
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'event_bound_elsewhere')
        self.assertEqual(self.calls, 0)

    def test_malformed_nested_ingress_shape_is_audited(self):
        for bad in (None, [], {'header': None, 'event': {'sender': {}, 'message': {}}}):
            self.assertFalse(admit_authenticated_event(bad, owner=self.owner, work=queue.Queue(),
                receiver_factory=self.open, clock=lambda: self.now, sink=self.lines.append))
        self.assertIn(self.r.audit.recent()[0]['reason'], ('malformed_event', 'source_not_allowed'))

    def test_audit_sink_failure_does_not_turn_success_into_retry(self):
        self.request()
        self.r.audit.sink = Mock(side_effect=OSError('stdout unavailable'))
        self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'accepted')
        self.assertEqual(self.count('asset_receipt_audit'), 1)
        self.receive()
        self.assertEqual(self.calls, 1)

    def test_stored_integrity_failure_has_safe_reason(self):
        self.request()
        asset = self.receive()
        (self.root / (asset['asset_id'] + '.quarantine')).write_bytes(b'corrupt')
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'quarantine_integrity_failed')
        self.assertEqual(self.calls, 1)

    def test_request_already_used_is_explicit(self):
        self.request()
        self.receive()
        self.event['event']['message']['message_id'] = 'different-message'
        with self.assertRaises(AssetError):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'request_already_used')
        self.assertEqual(self.calls, 1)

    def test_event_timestamp_and_ids_are_bounded_and_not_guessed(self):
        for value in ('bad', 1.2, True, {}, '9' * 100, -1):
            event = {'header': {'create_time': value}}
            self.assertIsNone(event_metadata(event)[2])
        self.assertIsNone(self.r.audit.tag('event', 'a' * 257))
        self.assertIsNone(self.r.audit.tag('event', {}))
        self.assertIsNone(self.r.audit.tag('event', '\ud800'))
        self.assertIsNone(utc(float('nan')))
        self.assertIsNone(utc(float('inf')))

    def test_audit_limit_and_reason_are_allowlisted(self):
        with self.assertRaises(ValueError):
            self.r.audit.recent(1000000)
        with self.assertRaises(ValueError):
            self.r.audit.record(event=self.event, reason='secret-from-exception', stage='request')

    def test_source_rejected_diagnostics_never_include_owner(self):
        self.event['event']['sender']['sender_id']['open_id'] = 'private-other-user'
        with self.assertRaises(ValueError):
            self.receive()
        self.assertEqual(self.r.last_receipt['reason'], 'source_not_allowed')
        self.assertNotIn('private-other-user', '\n'.join(self.lines))
        self.assertEqual(self.calls, 0)

    def test_queue_overload_has_correlated_ingress_receipt(self):
        work = queue.Queue(maxsize=1)
        work.put_nowait(None)
        self.assertFalse(admit_authenticated_event(self.event, owner=self.owner, work=work,
            receiver_factory=self.open, clock=lambda: self.now, sink=self.lines.append))
        receipt = self.r.audit.recent()[0]
        self.assertEqual(receipt['reason'], 'queue_full')
        self.assertEqual(receipt['stage'], 'ingress')
        self.assertIsNotNone(receipt['event_ref'])
        self.assertFalse(receipt['download_attempt_recorded'])

    def test_ingress_invalid_content_does_not_save_callback(self):
        self.event['event']['message']['content'] = 'private-raw-body'
        self.assertFalse(admit_authenticated_event(self.event, owner=self.owner, work=queue.Queue(),
            receiver_factory=self.open, clock=lambda: self.now, sink=self.lines.append))
        self.assertEqual(self.r.audit.recent()[0]['reason'], 'malformed_event')
        self.assertNotIn('private-raw-body', '\n'.join(self.lines))

    def test_ingress_preserves_received_time_without_creating_false_receipt(self):
        work = queue.Queue()
        self.assertTrue(admit_authenticated_event(self.event, owner=self.owner, work=work,
            receiver_factory=self.open, clock=lambda: self.now, sink=self.lines.append))
        event, observed_at = work.get_nowait()
        self.assertEqual(observed_at, 100)
        self.assertEqual(event, self.event)
        self.assertEqual(self.count('asset_receipt_audit'), 0)
        self.assertEqual(self.calls, 0)

    def test_ingress_audit_failure_is_explicit_unknown(self):
        reject_at_ingress(self.event, 'queue_full', receiver_factory=Mock(side_effect=OSError('secret')),
                          clock=lambda: self.now, sink=self.lines.append)
        self.assertIn('outcome_unknown', self.lines[0])
        self.assertIn('audit_unavailable', self.lines[0])
        self.assertNotIn('secret', self.lines[0])


class ControllerReceiptTests(unittest.TestCase):
    def setUp(self):
        self.fixture = test_planning_assets.BridgeTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.f = self.fixture
        self.now = 100
        self.f.r.clock = self.f.r.q.clock = self.f.r.audit.clock = lambda: self.now
        self.f.propose()

    def test_expiry_prompt_is_read_only_and_does_not_ask_again(self):
        self.now = 200
        result = advance_exact_request(self.f.bridge, 'r')
        self.assertEqual(result['state'], 'request_expired')
        self.assertFalse(result['download_attempt_recorded'])
        self.assertIn('不会自动补抓', result['notice'])
        self.assertEqual(self.f.r.db.execute('SELECT count(*) FROM selected_asset_request').fetchone()[0], 0)

    def test_completed_receipt_still_readable_after_expiry(self):
        self.f.evidence()
        advance_exact_request(self.f.bridge, 'r')
        event = test_attachment_event.EventTests()
        event.setUp()
        self.f.r.receive_authenticated_sdk(event.event, enabled=True)
        first = advance_exact_request(self.f.bridge, 'r')
        self.now = 201
        self.assertEqual(advance_exact_request(self.f.bridge, 'r'), first)

    def test_revoked_authorization_still_blocks_historical_receipt(self):
        self.f.evidence()
        advance_exact_request(self.f.bridge, 'r')
        event = test_attachment_event.EventTests()
        event.setUp()
        self.f.r.receive_authenticated_sdk(event.event, enabled=True)
        self.now = 201
        self.f.db.execute("UPDATE planning_identity_bindings SET state='revoked'")
        with self.assertRaises(AssetError):
            advance_exact_request(self.f.bridge, 'r')

    def test_uncertain_attempt_never_becomes_awaiting_attachment_after_expiry(self):
        self.f.evidence()
        advance_exact_request(self.f.bridge, 'r')
        self.f.r.download = Mock(side_effect=OSError('uncertain'))
        event = test_attachment_event.EventTests()
        event.setUp()
        with self.assertRaises(OSError):
            self.f.r.receive_authenticated_sdk(event.event, enabled=True)
        self.now = 201
        self.assertEqual(advance_exact_request(self.f.bridge, 'r')['state'], 'download_outcome_unresolved')
        self.f.r.download.assert_called_once()


if __name__ == '__main__':
    unittest.main()
