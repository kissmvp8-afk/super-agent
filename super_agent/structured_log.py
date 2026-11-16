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
    'delivery_done', 'delivery_item', 'recovery_done', 'recovery_item', 'delivery_held',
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
_TS = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\Z')
REQUIRED = ('ts', 'level', 'component', 'run_id', 'event')
STRING_FIELDS = frozenset({'error_type'})   # fields whose value is always text, so readers may rely on it
COMPONENT_NAME = _NAME   # for readers: what a component name looks like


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


def check_record(value):
    """A parsed log line exactly as StructuredLog.emit can write it, or ValueError. For readers (tools/log_query.py): the same
    vocabularies and the same value rule as emit, so a reader accepts nothing the writer could not have produced. Types are
    checked before any lookup, so a value of an unexpected type is refused, never a crash."""
    if type(value) is not dict:
        raise ValueError('not an object')
    allowed = set(REQUIRED) | {'correlation_id', 'code'} | FIELD_KEYS
    if any(type(key) is not str or key not in allowed for key in value):
        raise ValueError('key outside the vocabulary')
    if any(type(value.get(key)) is not str for key in REQUIRED):
        raise ValueError('required keys are strings')
    if not _TS.match(value['ts']):
        raise ValueError('timestamp format')
    datetime.strptime(value['ts'], '%Y-%m-%dT%H:%M:%S.%fZ')   # a real date and time
    if value['level'] not in LEVELS or value['event'] not in EVENTS:
        raise ValueError('level or event outside the vocabulary')
    if not _NAME.match(value['component']):
        raise ValueError('component name')
    if not _VALUE.match(value['run_id']) or _SECRET.search(value['run_id']):
        raise ValueError('run id')
    if 'correlation_id' in value:
        correlation = value['correlation_id']
        if type(correlation) is not str or not _CORRELATION.match(correlation) or _SECRET.search(correlation):
            raise ValueError('correlation id')
    if 'code' in value and (type(value['code']) is not str or value['code'] not in CODES):
        raise ValueError('code outside the vocabulary')
    for key in FIELD_KEYS & set(value):
        field = value[key]
        if key in STRING_FIELDS and type(field) is not str:   # error_fields() only ever writes a class name here
            raise ValueError('field must be text: %s' % key)
        if field == REDACTED and type(field) is str:
            continue
        kept = StructuredLog._value(field)
        if type(kept) is not type(field) or kept != field:
            raise ValueError('field value emit would not write: %s' % key)
    return value
