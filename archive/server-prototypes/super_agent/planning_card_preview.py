"""Read-only preview of the card a RUN v2 authorization would name (docs/planning-run-protocol-v2.md, section 5).

    python -m super_agent.planning_card_preview --db PATH --command-id ID --decision-key KEY

Prints the question as the owner would read it and its `card_sha256`, for an operator to copy into a `sends` entry. It opens the
database read-only (mode=ro), writes nothing, claims nothing, sends nothing and makes no network call. It never writes a control
document. A question that does not exist yet (it is created when the task publishes it) prints an error and exits 1.
"""
import argparse
import json
import sys

from .planning_card_digest import ASK_FIELDS, card_digest, read_only_connection, stored_ask


def preview(path, command_id, decision_key):
    db = read_only_connection(path)
    try:
        ask = stored_ask(db, command_id, decision_key)
    finally:
        db.close()
    if ask is None:
        return None
    return {'command_id': command_id, 'decision_key': decision_key, **{field: ask[field] for field in ASK_FIELDS},
            'card_sha256': card_digest(command_id, decision_key, ask)}


def main(argv=None):
    parser = argparse.ArgumentParser(prog='planning_card_preview', description=__doc__.split('\n')[1])
    parser.add_argument('--db', required=True)
    parser.add_argument('--command-id', required=True)
    parser.add_argument('--decision-key', required=True)
    arguments = parser.parse_args(argv)
    try:
        result = preview(arguments.db, arguments.command_id, arguments.decision_key)
    except Exception:
        print('preview failed: the database could not be read', file=sys.stderr)
        return 1
    if result is None:
        print('no stored question for this command and decision key', file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
