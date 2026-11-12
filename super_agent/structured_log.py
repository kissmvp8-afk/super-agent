"""Structured log lines for journald: one JSON object per line, fixed vocabulary, never free text.

Off unless a caller builds a StructuredLog (the services do so only behind their explicit `--structured-log` option);
NullLog is the default everywhere and writes nothing, so default behavior is unchanged.

Every line has: ts (UTC), level, component, run_id (one per process), event, and optionally correlation_id, code and a few
allowlisted fields. What cannot get in:
  * event, code and field names come from fixed vocabularies; an unknown one is a programming error (ValueError), so a test
    catches it and nothing arbitrary is ever printed;
  * field values are booleans, integers or short identifier-like strings; anything else (spaces, non-ASCII, long text, or
    anything that looks like a credential) is replaced by "<redacted>", so a message body or secret cannot ride along;
  * exceptions are logged by class name and a fixed code only: never their message or traceback.
info goes to stdout, warning and error to stderr; every line is flushed.
"""
from datetime import datetime, timezone
import json
import re
import sys
from uuid import uuid4

LEVELS = ('info', 'warning', 'error')
EVENTS = frozenset({
    'service_start', 'service_exit', 'config_valid', 'config_invalid', 'service_error',
    'delivery_done', 'delivery_item', 'recovery_done', 'recovery_item',
    'listener_start', 'listener_stop', 'listener_failed', 'event_accepted', 'event_rejected',
    'entry_start', 'entry_ready', 'status_written', 'entry_unavailable', 'entry_stop',
})
CODES = frozenset({
    'ok', 'config_invalid', 'disabled', 'selection_rejected', 'command_error', 'io_error', 'database_error',
    'interrupted', 'listener_failed', 'event_rejected', 'control_invalid', 'unexpected',
})
FIELD_KEYS = frozenset({
    'mode', 'exit_code', 'command_id', 'outcome', 'count', 'accepted', 'not_retried', 'conflict', 'retry_later',
    'error_type', 'hub_online', 'state', 'requested',
})
_NAME = re.compile(r'[a-z][a-z0-9_]{0,47}\Z')
_VALUE = re.compile(r'[A-Za-z0-9._:-]{1,128}\Z')
_CORRELATION = re.compile(r'[A-Za-z0-9._:-]{1,128}\Z')
_SECRET = re.compile(r'(?i)(token|secret|passw|bearer|api[_-]?key|authorization|ghp_|gho_|sk-|xox[bp]-|cli_)')
REDACTED = '<redacted>'


class NullLog:
    """The default: writes nothing."""
    enabled = False
    run_id = None

    def emit(self, event, **fields):
        return None

    def bind(self, correlation_id):
        return self


def exception_code(error):
    """A fixed code for an exception, chosen by its type only."""
    import sqlite3
    from .command_inbox import CommandError, CommandSelectionError
    if isinstance(error, KeyboardInterrupt):
        return 'interrupted'
    if isinstance(error, CommandSelectionError):
        return 'selection_rejected'
    if isinstance(error, CommandError):
        return 'command_error'
    if isinstance(error, sqlite3.Error):
        return 'database_error'
    if isinstance(error, OSError):
        return 'io_error'
    return 'unexpected'


def error_fields(error):
    """What may be logged about an exception: its class name and a fixed code."""
    name = type(error).__name__
    return {'error_type': name if _VALUE.match(name) else 'Exception', 'code': exception_code(error)}


class StructuredLog:
    enabled = True

    def __init__(self, component, *, stdout=None, stderr=None, clock=None, run_id=None, correlation_id=None):
        if not _NAME.match(component):
            raise ValueError('component must be a short lowercase name')
        self.component = component
        self._stdout, self._stderr = stdout, stderr
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self.run_id = run_id or uuid4().hex
        self._correlation = correlation_id

    def bind(self, correlation_id):
        if not _CORRELATION.match(str(correlation_id)) or _SECRET.search(str(correlation_id)):
            raise ValueError('correlation id must be a short identifier')
        return StructuredLog(self.component, stdout=self._stdout, stderr=self._stderr, clock=self._clock,
                             run_id=self.run_id, correlation_id=str(correlation_id))

    @staticmethod
    def _value(value):
        if isinstance(value, bool) or (isinstance(value, int) and not isinstance(value, bool) and -2**53 < value < 2**53):
            return value
        if isinstance(value, str) and _VALUE.match(value) and not _SECRET.search(value):
            return value
        return REDACTED

    def emit(self, event, *, level='info', code=None, **fields):
        if event not in EVENTS:
            raise ValueError('unknown event')
        if level not in LEVELS:
            raise ValueError('unknown level')
        if code is not None and code not in CODES:
            raise ValueError('unknown code')
        if any(key not in FIELD_KEYS for key in fields):
            raise ValueError('field not in the allowlist')
        record = {'ts': self._clock().strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z', 'level': level,
                  'component': self.component, 'run_id': self.run_id, 'event': event}
        if self._correlation is not None:
            record['correlation_id'] = self._correlation
        if code is not None:
            record['code'] = code
        for key, value in fields.items():
            record[key] = self._value(value)
        line = json.dumps(record, sort_keys=True, separators=(',', ':'), ensure_ascii=True)
        stream = (self._stdout or sys.stdout) if level == 'info' else (self._stderr or sys.stderr)
        stream.write(line + '\n')
        stream.flush()
        return record
