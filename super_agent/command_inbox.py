"""Offline intent inbox. No HTTP listener, Lark transport, AI or bootstrap calls.

The injected verifier MUST authenticate the actual platform event and resolve the
actor; never implement it by trusting JSON fields such as verified=True. Whitelist
membership is authorization AFTER authentication, not a substitute for it.
"""
from .confined_sqlite import connect as connect_database
from dataclasses import dataclass
import sqlite3
from typing import Protocol
from uuid import uuid4


class CommandError(ValueError):
    pass


class CommandSelectionError(CommandError):
    """Explicit selection rejected before any command in this request is claimed."""


def _utf8(value):
    """Reject unpaired surrogates before strings reach SQLite or adapters."""
    try:
        value.encode('utf-8', errors='strict')
    except UnicodeEncodeError:
        raise CommandError('text fields must contain valid Unicode scalar values') from None


@dataclass(frozen=True)
class Source:
    tenant_id: str
    app_id: str
    conversation_id: str
    actor_id: str

    def __post_init__(self):
        for value in (self.tenant_id, self.app_id, self.conversation_id, self.actor_id):
            if not isinstance(value, str) or not value.strip() or len(value) > 256:
                raise CommandError('invalid source identifier')
            _utf8(value)


@dataclass(frozen=True)
class VerifiedIntent:
    source: Source
    message_id: str
    text: str
    kind: str = 'development_intent'


class EventVerifier(Protocol):
    def verify(self, envelope: object) -> VerifiedIntent:
        """Authenticate event, reject bots/replays outside platform validity, decode text."""


@dataclass(frozen=True)
class Intent:
    command_id: str
    source: Source
    message_id: str
    text: str
    destination: str = 'first_module'


@dataclass(frozen=True)
class ModuleReceipt:
    command_id: str
    accepted: bool


class FirstModule(Protocol):
    def accept_intent(self, intent: Intent) -> ModuleReceipt:
        """Durably accept using command_id as idempotency key. Not plan approval."""


class CommandInbox:
    """One connection per thread. Shared SQLite file provides durable deduplication.

    dispatch is opt-in and claim-before-call. Crash/timeout after claim is not safe
    to retry. Reconciliation needs independent module evidence and is intentionally
    not implemented here. Commands contain potentially private original user text;
    protect the database and do not place credentials in intent messages.
    """
    def __init__(self, path, *, verifier: EventVerifier, allowed_sources):
        self.verifier = verifier
        self.allowed = frozenset(allowed_sources)
        if not self.allowed or any(type(s) is not Source for s in self.allowed):
            raise CommandError('explicit trusted source allowlist required')
        self.db = connect_database(path, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute('''CREATE TABLE IF NOT EXISTS command_intents (
          command_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, app_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL, actor_id TEXT NOT NULL,
          message_id TEXT NOT NULL, text TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('pending','claimed','accepted','uncertain')),
          UNIQUE(tenant_id, app_id, message_id))''')
        self.db.commit()

    def close(self):
        self.db.close()

    def receive(self, envelope):
        try:
            event = self.verifier.verify(envelope)
        except Exception:
            raise CommandError('event authentication failed') from None
        if type(event) is not VerifiedIntent or type(event.source) is not Source:
            raise CommandError('verifier must return a verified intent')
        if event.source not in self.allowed:
            raise CommandError('source is not authorized')
        if event.kind != 'development_intent':
            raise CommandError('only development intents belong in this inbox')
        if not isinstance(event.message_id, str) or not event.message_id.strip() or len(event.message_id) > 256:
            raise CommandError('invalid platform message identity')
        if not isinstance(event.text, str) or not event.text.strip() or len(event.text) > 20000:
            raise CommandError('intent must be nonempty text of at most 20000 characters')
        _utf8(event.message_id)
        _utf8(event.text)
        s = event.source
        with self.db:
            self.db.execute('INSERT OR IGNORE INTO command_intents VALUES (?,?,?,?,?,?,?,?)',
                            (uuid4().hex, s.tenant_id, s.app_id, s.conversation_id,
                             s.actor_id, event.message_id, event.text, 'pending'))
            row = self.db.execute('SELECT * FROM command_intents WHERE tenant_id=? AND app_id=? AND message_id=?',
                                  (s.tenant_id, s.app_id, event.message_id)).fetchone()
            if (row['conversation_id'], row['actor_id'], row['text']) != (s.conversation_id, s.actor_id, event.text):
                raise CommandError('platform identity reused with changed content or source')
        return self._intent(row)

    @staticmethod
    def _intent(row):
        return Intent(row['command_id'], Source(row['tenant_id'], row['app_id'],
                      row['conversation_id'], row['actor_id']), row['message_id'], row['text'])

    def _row(self, command_id):
        if not isinstance(command_id, str) or not command_id.strip() or len(command_id) > 256:
            raise CommandError('invalid command identity')
        _utf8(command_id)
        row = self.db.execute('SELECT * FROM command_intents WHERE command_id=?', (command_id,)).fetchone()
        if row is None:
            raise CommandError('unknown command')
        # A reopened database cannot bypass the currently configured allowlist.
        if self._intent(row).source not in self.allowed:
            raise CommandError('stored source is not authorized')
        return row

    def state(self, command_id):
        return self._row(command_id)['state']

    def dispatch_selected(self, command_ids, module: FirstModule, *, enabled=False, limit=20):
        """Validate and claim the entire explicit set before any external handoff."""
        if enabled is not True:
            raise CommandError('first module dispatch is disabled')
        if type(limit) is not int or not 1 <= limit <= 100:
            raise CommandError('delivery limit must be 1 to 100')
        if not isinstance(command_ids, (list, tuple)) or not command_ids:
            raise CommandSelectionError('nonempty command ID list required')
        ids = []
        for command_id in command_ids:
            if not isinstance(command_id, str):
                raise CommandSelectionError(f'{command_id!a}: invalid command identity')
            if command_id not in ids:
                ids.append(command_id)
        if len(ids) > limit:
            raise CommandSelectionError(f'{len(ids)} distinct command IDs exceed limit {limit}')
        intents = []
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            # No scan or batch top-up: the writer lock covers ALL eligibility
            # checks and claims. Any failure rolls the entire selection back.
            for command_id in ids:
                try:
                    row = self._row(command_id)
                    if row['state'] != 'pending':
                        raise CommandError('not pending (state=' + row['state'] + ')')
                except CommandError as exc:
                    raise CommandSelectionError(f'{command_id!a}: {exc}') from None
                intents.append(self._intent(row))
            for intent in intents:
                changed = self.db.execute(
                    "UPDATE command_intents SET state='claimed' WHERE command_id=? AND state='pending'",
                    (intent.command_id,)).rowcount
                if changed != 1:
                    raise CommandSelectionError(f'{intent.command_id!a}: no longer pending')
        # Cross-database acceptance is NOT batch atomic. Once committed, a
        # crash may leave claimed records; never reset them or retry blindly.
        results = []
        for intent in intents:
            try:
                self._dispatch_claimed(intent, module)
                results.append((intent.command_id, 'accepted'))
            except CommandError:
                results.append((intent.command_id, 'not_retried'))
        return tuple(results)

    def dispatch(self, command_id, module: FirstModule, *, enabled=False):
        if enabled is not True:
            raise CommandError('first module dispatch is disabled')
        intent = self._intent(self._row(command_id))
        with self.db:
            changed = self.db.execute("UPDATE command_intents SET state='claimed' WHERE command_id=? AND state='pending'",
                                      (command_id,)).rowcount
            if changed != 1:
                raise CommandError('command already claimed; no automatic resend')
        return self._dispatch_claimed(intent, module)

    def _dispatch_claimed(self, intent, module):
        """Internal continuation, only for intents claimed by this call."""
        command_id = intent.command_id
        try:
            receipt = module.accept_intent(intent)
            if type(receipt) is not ModuleReceipt or receipt.command_id != command_id or receipt.accepted is not True:
                raise CommandError('invalid module receipt')
        except Exception:
            with self.db:
                self.db.execute("UPDATE command_intents SET state='uncertain' WHERE command_id=?", (command_id,))
            raise CommandError('module outcome unknown; reconcile independently, no resend') from None
        with self.db:
            self.db.execute("UPDATE command_intents SET state='accepted' WHERE command_id=?", (command_id,))
        return receipt
