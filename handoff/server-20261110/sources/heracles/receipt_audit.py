"""Private, bounded receipt diagnostics. Never include callback bodies or secrets.

Correlation tags use a random per-store key. They are pseudonymous, not an
anonymity guarantee. The key is not an authentication/access credential.
"""
from datetime import datetime, timezone
import hashlib
import hmac
import json
import math
import secrets

REASONS = frozenset({
    'accepted', 'duplicate_verified', 'receiver_disabled', 'source_not_allowed',
    'unsupported_message_type', 'malformed_event', 'request_not_selected',
    'request_not_owned', 'request_expired', 'request_cancelled',
    'requested_type_mismatch', 'prior_attempt_unresolved', 'request_already_used',
    'missing_quarantine_record', 'quarantine_integrity_failed', 'event_bound_elsewhere',
    'download_or_quarantine_failed', 'queue_full', 'internal_error',
    'resource_response_rejected', 'size_limit_exceeded', 'content_signature_mismatch',
    'invalid_byte_stream', 'resource_truncated_or_empty', 'download_authentication_failed',
})
STAGES = frozenset({'ingress', 'validation', 'request', 'download', 'quarantine', 'complete'})


def utc(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        return None
    try:
        return datetime.fromtimestamp(value, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    except (ValueError, OverflowError, OSError):
        return None


def event_metadata(event):
    """Only bounded envelope metadata, never content, filename, or resource key."""
    if type(event) is not dict:
        return None, None, None
    header = event.get('header')
    payload = event.get('event')
    header = header if type(header) is dict else {}
    payload = payload if type(payload) is dict else {}
    message = payload.get('message')
    message = message if type(message) is dict else {}
    stamp = header.get('create_time')
    # Lark event header create_time is milliseconds. It is diagnostic only and
    # must NEVER be used to authorize a post-expiry download.
    if type(stamp) is str and stamp.isascii() and stamp.isdigit() and 1 <= len(stamp) <= 16:
        stamp = int(stamp)
    event_at = utc(stamp / 1000) if type(stamp) is int and 0 <= stamp <= 253402300799000 else None
    return header.get('event_id'), message.get('message_id'), event_at


def attachment_reason(exc):
    # Map only local filter messages, not raw exception text into a log.
    return {'source not allowed': 'source_not_allowed',
            'unsupported message type': 'unsupported_message_type'}.get(str(exc), 'malformed_event')


def download_reason(exc):
    # Fixed local errors only. Unknown/network failures intentionally stay broad.
    return {
        'resource response rejected': 'resource_response_rejected',
        'compressed transfer rejected': 'resource_response_rejected',
        'invalid or excessive declared size': 'size_limit_exceeded',
        'resource exceeds byte cap': 'size_limit_exceeded',
        'attachment exceeds size cap': 'size_limit_exceeded',
        'attachment signature mismatch': 'content_signature_mismatch',
        'invalid byte stream': 'invalid_byte_stream',
        'binary chunks required': 'invalid_byte_stream',
        'truncated or empty resource': 'resource_truncated_or_empty',
        'authentication failed': 'download_authentication_failed',
    }.get(str(exc), 'download_or_quarantine_failed')


def line(receipt):
    # Callers provide only records returned by ReceiptAudit.record, never an
    # exception, raw event, asset record or SDK object.
    return 'HERACLES_ASSET_RECEIPT ' + json.dumps(receipt, sort_keys=True, separators=(',', ':'), ensure_ascii=True)


class ReceiptAudit:
    def __init__(self, db, *, clock, sink=None):
        self.db, self.clock, self.sink = db, clock, sink
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS asset_receipt_audit_key (
          slot INTEGER PRIMARY KEY CHECK(slot=1), value BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS asset_receipt_audit (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL);
        ''')
        with self.db:
            self.db.execute('INSERT OR IGNORE INTO asset_receipt_audit_key VALUES (1,?)', (secrets.token_bytes(32),))
        self.key = bytes(self.db.execute('SELECT value FROM asset_receipt_audit_key WHERE slot=1').fetchone()[0])
        if len(self.key) != 32:
            raise ValueError('invalid audit key')

    def tag(self, namespace, value):
        if type(value) is not str or not value or len(value) > 256:
            return None
        try:
            data = (namespace + '\0' + value).encode('utf-8')
        except UnicodeError:
            return None
        return hmac.new(self.key, data, hashlib.sha256).hexdigest()[:32]

    def record(self, *, event, reason, stage, request_id=None, expires=None,
               download_attempt_recorded=False, received_at=None, asset_id=None):
        if reason not in REASONS or stage not in STAGES:
            raise ValueError('invalid receipt reason or stage')
        event_id, message_id, event_at = event_metadata(event)
        now = self.clock()
        record = {
            'version': 1, 'observed_at': utc(now),
            'received_at': utc(now if received_at is None else received_at),
            'event_created_at': event_at, 'event_time_is_diagnostic_only': True,
            'event_ref': self.tag('event', event_id),
            'message_ref': self.tag('message', message_id),
            'request_ref': self.tag('request', request_id),
            'request_expires_at': utc(expires),
            'asset_ref': self.tag('asset', asset_id),
            'outcome': 'quarantined' if reason in ('accepted', 'duplicate_verified') else 'not_accepted',
            'reason': reason, 'stage': stage, 'download_attempt_recorded': download_attempt_recorded is True,
            'malware_scanned': False, 'available_for_execution': False,
        }
        with self.db:
            cursor = self.db.execute('INSERT INTO asset_receipt_audit(payload) VALUES (?)',
                                     (json.dumps(record, sort_keys=True),))
        record['sequence'] = cursor.lastrowid
        if self.sink:
            try:
                self.sink(line(record))
            except Exception:
                # Durable audit already committed. A broken stdout sink must not
                # turn a verified success into a claimed failure or a retry.
                pass
        return record

    def recent(self, limit=20):
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError('bounded audit limit required')
        return [dict(json.loads(row[1]), sequence=row[0]) for row in self.db.execute(
            'SELECT sequence,payload FROM asset_receipt_audit ORDER BY sequence DESC LIMIT ?', (limit,))]
