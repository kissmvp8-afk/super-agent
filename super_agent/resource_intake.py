"""Intake interface for an external resource collector (Gemini): results enter the human review queue, nothing else.

docs/gemini-resource-intake.md. A batch is untrusted data. It is validated completely before anything is written (all or nothing),
every accepted item becomes a `pending` candidate (待审) through ResourceCatalog's proposal step, and an existing candidate is never
changed. Batches are keyed by tenant, scope, collector and batch id, and one batch is a single transaction.
The intake holds only a ReviewQueueSink, which exposes proposing and the batch ledger: it cannot decide, select, export, publish,
deploy, run code, fetch anything or send a message. Off unless constructed with enabled=True.
"""
from datetime import datetime, timezone
import hashlib
import json
import re

from . import sql_tokens
from .knowledge import KnowledgeStore, _safe_text
from .resource_catalog import ResourceCatalog, normalize_repository

ITEM_KEYS = {'repository', 'revision', 'summary', 'category', 'license_id'}
BATCH_KEYS = {'collector', 'batch_id', 'generated_at', 'items'}
_REVISION = re.compile(r'[0-9a-f]{40}\Z|[0-9a-f]{64}\Z')
_BATCH_ID = re.compile(r'[A-Za-z0-9._-]{1,64}\Z')
_TIME = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\Z')
MAX_BATCH_BYTES = 256 * 1024
MAX_ITEMS = 50


class IntakeError(ValueError):
    pass


def _unique_keys(pairs):
    keys = [key for key, _ in pairs]
    if len(set(keys)) != len(keys):
        raise ValueError('duplicate key')
    return dict(pairs)


def _no_constant(name):
    raise ValueError('non-standard JSON constant')


def strict_json(raw):
    """UTF-8 JSON without a byte order mark, duplicate keys (the last would silently win) or NaN/Infinity."""
    text = raw.decode('utf-8')
    if text.startswith('\ufeff'):
        raise ValueError('byte order mark')
    return json.loads(text, object_pairs_hook=_unique_keys, parse_constant=_no_constant)


LEDGER_COLUMNS = ['tenant', 'scope_kind', 'scope_id', 'collector', 'batch_id', 'digest', 'received_at', 'receipt']
LEDGER_TABLE = '''CREATE TABLE resource_intake_batches (
            tenant TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, collector TEXT NOT NULL,
            batch_id TEXT NOT NULL, digest TEXT NOT NULL, received_at TEXT NOT NULL, receipt TEXT NOT NULL,
            PRIMARY KEY(tenant, scope_kind, scope_id, collector, batch_id))'''
LEDGER_TRIGGERS = {
    'resource_intake_batches_no_update': ("CREATE TRIGGER resource_intake_batches_no_update BEFORE UPDATE ON resource_intake_batches "
                                          "BEGIN SELECT RAISE(ABORT, 'intake ledger is append only'); END"),
    'resource_intake_batches_no_delete': ("CREATE TRIGGER resource_intake_batches_no_delete BEFORE DELETE ON resource_intake_batches "
                                          "BEGIN SELECT RAISE(ABORT, 'intake ledger is append only'); END"),
}


def _check_ledger(db):
    """The ledger table and its triggers must be exactly ours: the table's own SQL (so its key, NOT NULLs and every constraint), the
    two append-only triggers with their exact bodies, and nothing else attached to it. A same-named trigger that does nothing would
    otherwise survive CREATE TRIGGER IF NOT EXISTS and silently make the ledger writable."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='resource_intake_batches'").fetchone()
    if row is None or not sql_tokens.same_definition(row[0], LEDGER_TABLE):   # token by token (super_agent/sql_tokens.py)
        raise IntakeError('the intake ledger has another layout; it is not keyed by tenant and scope')
    attached = {name: sql for name, sql in db.execute(
        "SELECT name, sql FROM sqlite_master WHERE tbl_name='resource_intake_batches' AND type IN ('trigger','index') AND sql IS NOT NULL")}
    if (set(attached) != set(LEDGER_TRIGGERS)
            or not all(sql_tokens.same_definition(attached[name], LEDGER_TRIGGERS[name]) for name in LEDGER_TRIGGERS)):
        raise IntakeError('the intake ledger has other triggers or indexes than its append-only ones')


class ReviewQueueSink:
    """The only capability handed to the intake: put one whole batch into the review queue of one tenant and scope. Nothing else
    is reachable through it. The ledger lookup, every proposal and the ledger entry are one write transaction: all or nothing."""

    def __init__(self, catalog, context, scope):
        if type(catalog) is not ResourceCatalog:
            raise IntakeError('resource catalog required')
        self._identity = KnowledgeStore._scope(context, scope)   # the caller must hold a grant for this scope
        self._catalog, self._context, self._scope = catalog, context, scope
        db = catalog.db
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='resource_intake_batches'").fetchone() is None:
            with db:   # table and triggers together; a concurrent first creation finds them already there
                db.execute('BEGIN IMMEDIATE')
                db.execute(LEDGER_TABLE.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS', 1))
                for sql in LEDGER_TRIGGERS.values():
                    db.execute(sql.replace('CREATE TRIGGER', 'CREATE TRIGGER IF NOT EXISTS', 1))
        try:
            _check_ledger(db)
        except IntakeError:
            db.rollback()
            raise

    def enqueue_batch(self, collector, batch_id, digest, items):
        """(receipt, repeated). A batch id is unique per tenant, scope and collector; the same content again returns the stored
        receipt, other content under a used id is refused. Any failure rolls back every proposal of the batch."""
        db, source = self._catalog.db, '%s:%s' % (collector, batch_id)
        with db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT digest, receipt FROM resource_intake_batches WHERE tenant=? AND scope_kind=? AND scope_id=? '
                             'AND collector=? AND batch_id=?', (*self._identity, collector, batch_id)).fetchone()
            if row is not None:
                if row[0] != digest:
                    raise IntakeError('this batch id was already used for different content')
                return json.loads(row[1]), True
            candidates, already = [], 0
            for item in items:
                candidate_id = self._catalog._propose_locked(
                    self._context, self._scope, repository=item['repository'], revision=item['revision'],
                    summary=item['summary'], category=item['category'], license_id=item['license_id'], analysis_source=source)
                result = self._catalog.get(self._context, self._scope, candidate_id)
                already += result['state'] != 'pending' or result.get('analysis_source') != source
                candidates.append({'repository': item['repository'], 'candidate_id': candidate_id, 'state': result['state']})
            receipt = {'collector': collector, 'batch_id': batch_id, 'digest': digest, 'items': len(items),
                       'already_known': already, 'candidates': candidates, 'published': False, 'decided': False}
            db.execute('INSERT INTO resource_intake_batches VALUES (?,?,?,?,?,?,?,?)',
                       (*self._identity, collector, batch_id, digest, datetime.now(timezone.utc).isoformat(),
                        json.dumps(receipt, sort_keys=True)))
        return receipt, False


def _item(value):
    if type(value) is not dict or set(value) != ITEM_KEYS:
        raise IntakeError('each item needs exactly: ' + ', '.join(sorted(ITEM_KEYS)))
    repository = normalize_repository(value['repository'])   # also accepts a GitHub URL alias; anything else is refused
    if type(value['revision']) is not str or not _REVISION.match(value['revision']):
        raise IntakeError('a fixed full commit (40 or 64 lowercase hex) is required')
    for key, limit in (('summary', 2000), ('category', 64), ('license_id', 64)):
        text = value[key]
        if type(text) is not str or not text.strip() or len(text) > limit:
            raise IntakeError('%s must be non-empty text of at most %d characters' % (key, limit))
        _safe_text(text, key)
    return {'repository': repository, 'revision': value['revision'], 'summary': value['summary'].strip(),
            'category': value['category'].strip(), 'license_id': value['license_id'].strip()}


def parse_batch(raw, *, collector):
    """Validate a whole batch (bytes of JSON). Returns (batch_id, items, digest) or raises IntakeError; writes nothing."""
    if type(raw) is not bytes or not 0 < len(raw) <= MAX_BATCH_BYTES:
        raise IntakeError('a batch is 1 to %d bytes of JSON' % MAX_BATCH_BYTES)
    try:
        value = strict_json(raw)   # no duplicate keys, no NaN, valid UTF-8
    except (ValueError, RecursionError):   # nesting deeper than the parser allows is a refusal too
        raise IntakeError('a batch must be strict JSON') from None
    if type(value) is not dict or set(value) != BATCH_KEYS:
        raise IntakeError('a batch needs exactly: ' + ', '.join(sorted(BATCH_KEYS)))
    if value['collector'] != collector:
        raise IntakeError('batch is from another collector')
    if type(value['batch_id']) is not str or not _BATCH_ID.match(value['batch_id']):
        raise IntakeError('batch_id must be a short identifier')
    if type(value['generated_at']) is not str or not _TIME.match(value['generated_at']):
        raise IntakeError('generated_at must be YYYY-MM-DDTHH:MM:SSZ')
    try:
        datetime.strptime(value['generated_at'], '%Y-%m-%dT%H:%M:%SZ')   # a real date and time (not 2026-99-99, 02-30, 24:00)
    except ValueError:
        raise IntakeError('generated_at must be a real date and time') from None
    if type(value['items']) is not list or not 1 <= len(value['items']) <= MAX_ITEMS:
        raise IntakeError('a batch has 1 to %d items' % MAX_ITEMS)
    try:
        items = [_item(item) for item in value['items']]
    except IntakeError:
        raise
    except ValueError as error:
        raise IntakeError(str(error)) from None
    keys = [(item['repository'], item['revision']) for item in items]
    if len(set(keys)) != len(keys):
        raise IntakeError('the same repository revision appears twice in the batch')
    return value['batch_id'], items, hashlib.sha256(raw).hexdigest()


class ResourceIntake:
    def __init__(self, sink, *, collector='gemini', enabled=False):
        if type(sink) is not ReviewQueueSink or type(enabled) is not bool:
            raise IntakeError('review-queue sink and explicit enablement required')
        if not _BATCH_ID.match(collector):
            raise IntakeError('collector must be a short identifier')
        self.sink, self.collector, self.enabled = sink, collector, enabled

    def submit(self, raw):
        """All items of a valid batch enter the review queue as pending; resubmitting the same batch returns the same receipt."""
        if self.enabled is not True:
            raise IntakeError('resource intake disabled')
        batch_id, items, digest = parse_batch(raw, collector=self.collector)
        receipt, repeated = self.sink.enqueue_batch(self.collector, batch_id, digest, items)
        return dict(receipt, repeated=repeated)
