"""Read-only diagnosis of commands that have not been fully handed to the planning intake.

For each command in the inbox that is not 'accepted' (or every command with include_accepted) it reports the id,
the inbox state, the times that exist, and stable reason codes, never the message text. It answers only from
evidence in the two databases; where there is none it says so (`no_attempt_recorded`,
`insufficient_evidence_target_unavailable`) and does not guess why a command is still pending.

Read-only by construction: both databases are opened with SQLite `mode=ro` plus `PRAGMA query_only`, a missing file
is an error (nothing is created), and neither CommandInbox nor PlanningIntake is constructed (their constructors
create tables).

    python -m super_agent.delivery_diagnostics --inbox INBOX.sqlite [--intake INTAKE.sqlite]
        [--allowed-source 'TENANT|APP|CONVERSATION|ACTOR' ...] [--control-dir DIR] [--all] [--limit N] [--format json|text]
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
from urllib.parse import quote

from .planning_hold import classify

SCHEMA_VERSION = 1
MAX_LIMIT = 1000
FIELDS = ('command_id', 'tenant_id', 'app_id', 'conversation_id', 'actor_id', 'message_id', 'text')
LEDGER_CODES = {'module_error', 'module_rejected', 'invalid_receipt'}
REASONS = (
    # policy
    'source_not_allowed',
    # validation
    'invalid_command_id', 'invalid_message_id', 'invalid_text', 'invalid_source',
    # the target already has it
    'target_has_same_command', 'target_has_conflicting_command', 'target_message_taken_by_other_command',
    # what the delivery ledger says
    'delivery_claimed_unfinished', 'delivery_uncertain', 'delivery_conflict_recorded',
    'ledger_last_error_module_error', 'ledger_last_error_module_rejected', 'ledger_last_error_invalid_receipt',
    'ledger_last_error_unknown_code', 'no_delivery_ledger_row',
    # nothing explains it
    'no_attempt_recorded', 'insufficient_evidence_target_unavailable',
    # accepted rows
    'accepted_and_in_target', 'accepted_but_missing_from_target',
)


def _open_readonly(path):
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError('database file not found')
    database = sqlite3.connect('file:' + quote(str(path.resolve())) + '?mode=ro', uri=True, timeout=10)
    database.row_factory = sqlite3.Row
    database.execute('PRAGMA query_only=ON')
    return database


def _has_table(database, name):
    return database.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def _blank_or_long(value, limit):
    return not isinstance(value, str) or not value.strip() or len(value) > limit


def _digest(*parts):
    return hashlib.sha256('\x1f'.join(parts).encode('utf-8', errors='replace')).hexdigest()[:12]


def validation_codes(row):
    codes = []
    if _blank_or_long(row['command_id'], 256):
        codes.append('invalid_command_id')
    if _blank_or_long(row['message_id'], 256):
        codes.append('invalid_message_id')
    if _blank_or_long(row['text'], 20000):
        codes.append('invalid_text')
    if any(_blank_or_long(row[key], 256) for key in ('tenant_id', 'app_id', 'conversation_id', 'actor_id')):
        codes.append('invalid_source')
    return codes


def parse_source(text):
    parts = text.split('|')
    if len(parts) != 4 or any(not part for part in parts):
        raise ValueError('allowed source must be TENANT|APP|CONVERSATION|ACTOR')
    return tuple(parts)


def diagnose(inbox_path, intake_path=None, *, allowed_sources=None, control_dir=None, include_accepted=False,
             limit=200, clock=None):
    if type(limit) is not int or not 1 <= limit <= MAX_LIMIT:
        raise ValueError('limit must be 1 to %d' % MAX_LIMIT)
    allowed = None if allowed_sources is None else {tuple(source) for source in allowed_sources}
    inbox = _open_readonly(inbox_path)
    try:
        if not _has_table(inbox, 'command_intents'):
            raise ValueError('not a command inbox database')
        ledger = {}
        if _has_table(inbox, 'delivery_outbox'):
            ledger = {row['command_id']: row for row in inbox.execute(
                'SELECT command_id,phase,attempts,last_error,prepared_at,updated_at FROM delivery_outbox')}
        target, target_error = None, None
        if intake_path is not None:
            try:
                target = _open_readonly(intake_path)
                if not _has_table(target, 'planning_intake'):
                    raise ValueError('not a planning intake database')
            except (OSError, sqlite3.Error, ValueError) as error:
                if target is not None:
                    target.close()
                target, target_error = None, type(error).__name__
        try:
            where = '' if include_accepted else "WHERE state!='accepted'"
            rows = inbox.execute('SELECT rowid AS position,* FROM command_intents ' + where + ' ORDER BY rowid LIMIT ?', (limit + 1,)).fetchall()
            truncated = len(rows) > limit
            commands = [_one(row, ledger.get(row['command_id']), target, intake_path is not None, allowed) for row in rows[:limit]]
        finally:
            if target is not None:
                target.close()
        counts_by_state, counts_by_primary = {}, {}
        for command in commands:
            counts_by_state[command['state']] = counts_by_state.get(command['state'], 0) + 1
            counts_by_primary[command['primary_reason']] = counts_by_primary.get(command['primary_reason'], 0) + 1
        moment = (clock or (lambda: datetime.now(timezone.utc)))()
        report = {'schema': SCHEMA_VERSION, 'generated_at': moment.strftime('%Y-%m-%dT%H:%M:%SZ'),
                  'read_only': True, 'message_text_included': False,
                  'allowed_sources_given': allowed is not None, 'target_database': 'not_given' if intake_path is None else
                  ('unavailable:' + target_error if target_error else 'read'),
                  'control_state': None if control_dir is None else classify(control_dir),
                  'listed': len(commands), 'truncated': truncated, 'by_state': dict(sorted(counts_by_state.items())),
                  'by_primary_reason': dict(sorted(counts_by_primary.items())), 'commands': commands}
        return report
    finally:
        inbox.close()


def _one(row, ledger, target, target_asked, allowed):
    reasons = []
    source = (row['tenant_id'], row['app_id'], row['conversation_id'], row['actor_id'])
    if allowed is not None and source not in allowed:
        reasons.append('source_not_allowed')
    reasons.extend(validation_codes(row))
    evidence = {'target_has_command': None, 'ledger_row': ledger is not None}
    target_row, accepted_at = None, None
    if target is not None:
        target_row = target.execute('SELECT * FROM planning_intake WHERE command_id=?', (row['command_id'],)).fetchone()
        evidence['target_has_command'] = target_row is not None
        if target_row is not None:
            same = all(target_row[key] == row[key] for key in FIELDS)
            if row['state'] != 'accepted' or not same:
                reasons.append('target_has_same_command' if same else 'target_has_conflicting_command')
            if _has_table(target, 'planning_intake_audit'):
                found = target.execute("SELECT occurred_at FROM planning_intake_audit WHERE task_id=? AND event='intent_accepted' ORDER BY sequence LIMIT 1",
                                       (target_row['task_id'],)).fetchone()
                accepted_at = found['occurred_at'] if found else None
        else:
            other = target.execute('SELECT 1 FROM planning_intake WHERE tenant_id=? AND app_id=? AND message_id=?',
                                   (row['tenant_id'], row['app_id'], row['message_id'])).fetchone()
            if other:
                reasons.append('target_message_taken_by_other_command')
    state = row['state']
    if state == 'claimed':
        reasons.append('delivery_claimed_unfinished')
    elif state == 'uncertain':
        reasons.append('delivery_uncertain')
    if ledger is not None:
        if ledger['phase'] == 'conflict':
            reasons.append('delivery_conflict_recorded')
        code = ledger['last_error']
        if code is not None:
            reasons.append('ledger_last_error_' + code if code in LEDGER_CODES else 'ledger_last_error_unknown_code')
    elif state in ('claimed', 'uncertain'):
        reasons.append('no_delivery_ledger_row')
    if state == 'accepted':
        if target is None:
            reasons.append('insufficient_evidence_target_unavailable')
        else:
            reasons.append('accepted_and_in_target' if target_row is not None else 'accepted_but_missing_from_target')
    elif state == 'pending' and not reasons:
        reasons.append('insufficient_evidence_target_unavailable' if target is None else 'no_attempt_recorded')
    elif state == 'pending' and target is None and target_asked:
        reasons.append('insufficient_evidence_target_unavailable')
    if not reasons:
        reasons.append('insufficient_evidence_target_unavailable' if target is None else 'no_attempt_recorded')
    return {
        'command_id': row['command_id'], 'position': row['position'], 'state': state,
        'source_digest': _digest(*source), 'text_chars': len(row['text']) if isinstance(row['text'], str) else None,
        'times': {'inbox_received_at': None, 'delivery_prepared_at': ledger['prepared_at'] if ledger else None,
                  'delivery_updated_at': ledger['updated_at'] if ledger else None, 'target_accepted_at': accepted_at},
        'time_note': 'the inbox table stores no receive time; position is its insertion order',
        'delivery_attempts': ledger['attempts'] if ledger else None,
        'target_state': target_row['state'] if target_row is not None else None,
        'evidence': evidence, 'primary_reason': reasons[0], 'reasons': reasons,
    }


def render_text(report):
    lines = ['generated_at=%s target_database=%s control_state=%s listed=%d truncated=%s' % (
        report['generated_at'], report['target_database'], report['control_state'], report['listed'], report['truncated']),
        'by_state: ' + json.dumps(report['by_state'], sort_keys=True),
        'by_primary_reason: ' + json.dumps(report['by_primary_reason'], sort_keys=True)]
    for command in report['commands']:
        lines.append('%s state=%s position=%s source=%s reasons=%s' % (
            command['command_id'], command['state'], command['position'], command['source_digest'], ','.join(command['reasons'])))
    return '\n'.join(lines)


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--inbox', required=True)
    parser.add_argument('--intake')
    parser.add_argument('--allowed-source', action='append', default=None, metavar='TENANT|APP|CONVERSATION|ACTOR')
    parser.add_argument('--control-dir')
    parser.add_argument('--all', action='store_true', help='include accepted commands')
    parser.add_argument('--limit', type=int, default=200)
    parser.add_argument('--format', choices=('json', 'text'), default='json')
    options = parser.parse_args(arguments)
    try:
        allowed = None if options.allowed_source is None else [parse_source(text) for text in options.allowed_source]
        report = diagnose(options.inbox, options.intake, allowed_sources=allowed, control_dir=options.control_dir,
                          include_accepted=options.all, limit=options.limit)
    except (OSError, sqlite3.Error, ValueError) as error:
        print('diagnosis unavailable: ' + type(error).__name__, file=sys.stderr)
        return 2
    print(json.dumps(report, indent=2, sort_keys=True) if options.format == 'json' else render_text(report))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
