"""The identity of a planning card for RUN v2 (docs/planning-run-protocol-v2.md): a digest of what the owner will read.

The card body that is sent contains a card id that the hub assigns when the question is published, so it cannot be known when an
operator writes an authorization. What the operator can read, and what must not change, is the local question: its title, text,
choices and `about`. The digest binds exactly those, plus the command and the decision key. The sender recomputes it from the
stored question (never from the hub's copy) and the preview tool prints the same value.
"""
import hashlib
import json
import sqlite3

ASK_FIELDS = ('title', 'text', 'options', 'about')


def card_digest(command_id, decision_key, ask):
    """sha256 of the canonical JSON of the command, the decision key and the four displayed fields."""
    body = {'command_id': command_id, 'decision_key': decision_key, **{field: ask[field] for field in ASK_FIELDS}}
    return hashlib.sha256(json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()


def stored_ask(db, command_id, decision_key):
    """The stored ask of the question for this command and key (read only), or None. Works on any sqlite3 connection."""
    row = db.execute('SELECT q.ask_json FROM planning_questions q JOIN planning_intake i ON i.task_id=q.task_id '
                     'WHERE i.command_id=? AND q.decision_key=?', (command_id, decision_key)).fetchone()
    if row is None:
        return None
    try:
        ask = json.loads(row[0])
    except (TypeError, ValueError):
        return None
    return ask if type(ask) is dict and all(field in ask for field in ASK_FIELDS) else None


def read_only_connection(path):
    """sqlite3 connection that cannot write (mode=ro)."""
    return sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=5)
