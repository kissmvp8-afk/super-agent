"""The desktop app's channel into the command inbox: the local replacement for Lark at the inbox's EventVerifier seam (docs/desktop.md).

Who is speaking: the owner, signed in to this operating-system account, typing into the desktop app that started this backend. The
backend talks only over the stdio pipes of that app process (super_agent/local_backend.py): there is no port, socket or file another
program could write requests into. Inside the backend a request becomes a LocalEnvelope; LocalVerifier accepts only an envelope it
issued itself in this process, exactly once. A JSON field such as "verified": true is never trusted, and nothing outside this module
can build an accepted envelope.

What it does: records a development request in the command inbox as `pending`, lists the requests of a project, and reports the control
state in plain words. It never claims, hands off, plans, sends or writes a control document; those stay behind HOLD and the code gates
(docs/hold-proof.md, docs/hermes-delivery-hold.md). The source of a request is
Source(TENANT, APP_ID, <project key>, <OS user>), so each project folder is its own conversation.
"""
import getpass
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import threading
from uuid import uuid4

from .command_inbox import CommandError, CommandInbox, Source, VerifiedIntent

TENANT = 'local'
APP_ID = 'super-agent-desktop'
MAX_TEXT = 20000
MAX_SUGGESTIONS = 5
INBOX_NAME = 'command-inbox.sqlite'
CONTROL_NAME = 'control'


class LocalChannelError(ValueError):
    """A request the local channel refuses; the message is plain Chinese for the app to show."""


def project_key(folder):
    """The stable conversation id of a project folder: 'p-' and 24 hex of the sha256 of its absolute, normalized path."""
    if type(folder) is not str or not folder.strip():
        raise LocalChannelError('请先选择一个项目文件夹')
    path = os.path.normpath(os.path.abspath(folder))
    if not os.path.isdir(path):
        raise LocalChannelError('这个项目文件夹不存在了，请重新选择')
    return 'p-' + hashlib.sha256(path.encode('utf-8', 'surrogatepass')).hexdigest()[:24]


def owner_name():
    try:
        name = getpass.getuser()
    except Exception:
        name = ''
    return (name or 'owner')[:256]


class LocalEnvelope:
    """One request typed by the owner. Only LocalVerifier.issue creates one that it will accept."""
    __slots__ = ('source', 'message_id', 'text')

    def __init__(self, source, message_id, text):
        self.source, self.message_id, self.text = source, message_id, text


class LocalVerifier:
    """Accepts exactly the envelopes it issued, each once (by object identity, not by any field's content)."""

    def __init__(self):
        self._issued = {}
        self._lock = threading.Lock()

    def issue(self, source, text, *, suggestion=None):
        if suggestion is None:
            message_id = 'local-' + uuid4().hex
        else:
            # The same card and position can be retried after a lost reply or an app restart.
            identity = json.dumps([source.conversation_id, source.actor_id, *suggestion])
            message_id = 'local-suggestion-' + hashlib.sha256(identity.encode('ascii')).hexdigest()
        envelope = LocalEnvelope(source, message_id, text)
        with self._lock:
            self._issued[id(envelope)] = envelope
        return envelope

    def verify(self, envelope):
        with self._lock:
            issued = self._issued.pop(id(envelope), None)
        if issued is None or issued is not envelope or type(envelope) is not LocalEnvelope:
            raise CommandError('not a request typed into this app')
        return VerifiedIntent(envelope.source, envelope.message_id, envelope.text)

    def withdraw(self, envelope):
        with self._lock:
            self._issued.pop(id(envelope), None)


PLAIN_STATES = {
    'pending': '已记下',
    'claimed': '正在交给规划',
    'accepted': '已交给规划',
    'uncertain': '交接结果不确定，需要人工核对',
}


def _request_item(row):
    return {'id': row['command_id'], 'text': row['text'], 'state': row['state'],
            'plain': PLAIN_STATES.get(row['state'], row['state'])}


class _BorrowedLedger:
    """Context manager for a persistent ledger cached on LocalChannel."""
    __slots__ = ('_channel', '_key', '_ledger')

    def __init__(self, channel, key, ledger):
        self._channel, self._key, self._ledger = channel, key, ledger

    def __enter__(self):
        return self._ledger

    def __exit__(self, exc_type, exc_val, exc_tb):
        if exc_type is not None:
            try:
                if self._ledger.db.in_transaction:
                    self._ledger.db.rollback()
            except Exception:
                pass
            if issubclass(exc_type, sqlite3.Error):
                self._channel._drop_ledger(self._key)


class _TransientLedger:
    """Context manager for a one-shot ledger opened and closed per call."""
    __slots__ = ('_ledger',)

    def __init__(self, ledger):
        self._ledger = ledger

    def __enter__(self):
        return self._ledger

    def __exit__(self, *exc):
        self._ledger.close()


class LocalChannel:
    def __init__(self, data_dir, *, keep_open=False):
        self.data_dir = Path(data_dir)
        if not self.data_dir.is_absolute():
            raise LocalChannelError('数据目录必须是绝对路径')
        if self.data_dir.is_symlink():
            raise LocalChannelError('数据目录不能是链接')
        # The folders above it are resolved once, here, from the app's own setting: on macOS /tmp, /var and the default TMPDIR
        # (/var/folders/...) are symlinks to /private/..., and the locks (super_agent/stable_lock.py) refuse a symlink at any level.
        # (POSIX only: the locks are POSIX locks, and on Windows realpath would only expand short names like RUNNER~1.)
        if os.name == 'posix':
            self.data_dir = Path(os.path.realpath(self.data_dir.parent)) / self.data_dir.name
        self.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        if os.name == 'posix':
            info = self.data_dir.stat()
            if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077:
                raise LocalChannelError('数据目录必须只属于当前用户（权限 700）')
        self.inbox_path = self.data_dir / INBOX_NAME
        self.control_dir = self.data_dir / CONTROL_NAME
        self.verifier = LocalVerifier()
        self.owner = owner_name()
        self._keep_open = bool(keep_open)
        self._read_inbox = None   # (st_dev, st_ino, CommandInbox)
        self._ledgers = {}        # (kind, name) -> (st_dev, st_ino, ledger)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self):
        """Close any persistent SQLite connections held by this channel."""
        if self._read_inbox is not None:
            _, _, inbox = self._read_inbox
            self._read_inbox = None
            try:
                inbox.close()
            except Exception:
                pass
        for key in list(self._ledgers):
            self._drop_ledger(key)

    def _drop_ledger(self, key):
        entry = self._ledgers.pop(key, None)
        if entry is not None:
            try:
                entry[2].close()
            except Exception:
                pass

    def _file_identity(self, path):
        try:
            st = path.stat()
            return (st.st_dev, st.st_ino)
        except OSError:
            return None

    def open_ledger(self, kind, name):
        """Open a ledger next to the inbox, reusing the connection when keep_open is enabled and the file inode is unchanged."""
        path = self.data_dir / name
        if not self._keep_open:
            return _TransientLedger(kind(path))
        key = (kind, name)
        entry = self._ledgers.get(key)
        if entry is not None:
            ident = self._file_identity(path)
            if ident is not None and ident == (entry[0], entry[1]):
                return _BorrowedLedger(self, key, entry[2])
            self._drop_ledger(key)
        ledger = kind(path)
        ident = self._file_identity(path)
        if ident is not None:
            self._ledgers[key] = (ident[0], ident[1], ledger)
            return _BorrowedLedger(self, key, ledger)
        return _TransientLedger(ledger)

    def source(self, folder):
        return Source(TENANT, APP_ID, project_key(folder), self.owner)

    def _inbox(self, source):
        return CommandInbox(self.inbox_path, verifier=self.verifier, allowed_sources=[source])

    def _read_db(self, source):
        """Return (inbox, should_close) for read-only inbox queries."""
        if not self._keep_open:
            return self._inbox(source), True
        ident = self._file_identity(self.inbox_path)
        if self._read_inbox is not None:
            dev, ino, inbox = self._read_inbox
            if ident is not None and (dev, ino) == ident:
                return inbox, False
            self._read_inbox = None
            try:
                inbox.close()
            except Exception:
                pass
        inbox = self._inbox(source)
        ident = self._file_identity(self.inbox_path)
        if ident is not None:
            self._read_inbox = (ident[0], ident[1], inbox)
            return inbox, False
        return inbox, True

    def submit(self, folder, text):
        """Record one request as pending. Returns {id, text, state, plain}."""
        return self._record(folder, [(None, text)])[0]

    def submit_suggestions(self, folder, message_id, suggestions):
        """Record the selected positions on one coordinator card, with stable request IDs for retries."""
        if type(message_id) is not str or not message_id.strip() or len(message_id) > 120:
            raise LocalChannelError('找不到这组建议任务')
        if type(suggestions) is not list or not 1 <= len(suggestions) <= MAX_SUGGESTIONS:
            raise LocalChannelError('请选择这组建议中的任务')
        entries = []
        indices = set()
        for suggestion in suggestions:
            index = suggestion.get('index') if type(suggestion) is dict else None
            if type(index) is not int or not 0 <= index < MAX_SUGGESTIONS or index in indices:
                raise LocalChannelError('建议任务的选择有误')
            indices.add(index)
            entries.append(((message_id, index), suggestion.get('text')))
        return self._record(folder, entries)

    def _record(self, folder, entries):
        for _, text in entries:
            if type(text) is not str or not text.strip():
                raise LocalChannelError('请先写下你想做什么')
            if len(text) > MAX_TEXT:
                raise LocalChannelError('内容太长了（最多 %d 个字），请分几次发' % MAX_TEXT)
        source = self.source(folder)
        inbox = self._inbox(source)
        envelopes = [self.verifier.issue(source, text, suggestion=key) for key, text in entries]
        try:
            result = []
            for intent in inbox.receive_batch(envelopes):
                state = inbox.state(intent.command_id)
                result.append({'id': intent.command_id, 'text': intent.text, 'state': state, 'plain': PLAIN_STATES[state]})
            return result
        except CommandError:
            raise LocalChannelError('这条需求没能记下来，请再试一次') from None
        finally:
            for envelope in envelopes:
                self.verifier.withdraw(envelope)
            inbox.close()

    def requests(self, folder, limit=100):
        """The requests of this project, oldest first: [{id, text, state, plain}]. Read only."""
        source = self.source(folder)
        if not self.inbox_path.exists():
            return []
        inbox, should_close = self._read_db(source)
        try:
            rows = inbox.db.execute(
                'SELECT command_id, text, state FROM command_intents WHERE tenant_id=? AND app_id=? AND conversation_id=? '
                'AND actor_id=? ORDER BY rowid DESC LIMIT ?',
                (source.tenant_id, source.app_id, source.conversation_id, source.actor_id, int(limit))).fetchall()
        except sqlite3.Error:
            if not should_close and self._read_inbox is not None:
                self._read_inbox = None
                try:
                    inbox.close()
                except Exception:
                    pass
            raise
        finally:
            if should_close:
                inbox.close()
        return [_request_item(row) for row in reversed(rows)]

    def request(self, folder, request_id):
        """One request of this project, or LocalChannelError (a request of another project is not found)."""
        if type(request_id) is not str or not request_id or len(request_id) > 256:
            raise LocalChannelError('找不到这条需求')
        source = self.source(folder)
        if self.inbox_path.exists():
            inbox, should_close = self._read_db(source)
            try:
                row = inbox.db.execute(
                    'SELECT command_id, text, state FROM command_intents WHERE command_id=? AND tenant_id=? AND app_id=? '
                    'AND conversation_id=? AND actor_id=?',
                    (request_id, source.tenant_id, source.app_id, source.conversation_id, source.actor_id)).fetchone()
                if row is not None:
                    return _request_item(row)
            except sqlite3.Error:
                if not should_close and self._read_inbox is not None:
                    self._read_inbox = None
                    try:
                        inbox.close()
                    except Exception:
                        pass
                raise
            finally:
                if should_close:
                    inbox.close()
        raise LocalChannelError('找不到这条需求')

    def status(self):
        """The server control state (read only; with every code gate off, as shipped, the server's work is always paused) and, in plain
        words, how work starts in the app: only after the user approves an outline and the start (super_agent/local_work.py)."""
        try:
            from .planning_hold import classify
            state = classify(str(self.control_dir))
        except ImportError:   # the control reader's lock needs a Unix system; elsewhere the state cannot be read, so: paused
            state = 'unreadable'
        return {'paused': True, 'state': state,
                'plain': '每条需求先规划：你确认大纲、同意开工后，AI 才会动手；随时可以停下。'}
