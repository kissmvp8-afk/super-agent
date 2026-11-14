"""Idempotent local commit of one answered resource review.

    recorded planning answer -> catalog decision -> completion marker

No sends, listeners, platform calls or credentials. Every step may be repeated
after a crash at any point: the catalog deduplicates by the authenticated event
identity and re-checks the trusted planning evidence through its verifier, and
markers are published atomically without ever replacing an existing file.

Nothing here infers a decision. A missing, ambiguous or conflicting ledger
raises ReviewCommitError and leaves the review for explicit reconciliation.
"""
import json
from contextlib import ExitStack
from super_agent.confined_sqlite import connect as connect_database
import os
from pathlib import Path
import secrets
import sqlite3
import stat

from resource_decision_bridge import DECISIONS
from super_agent.planning_hold import (
    PlanningHoldDenied, SOURCE_KEYS, require_planning_consumption,
)

COMPLETION = 'completion.json'
RETIREMENT = 'retired.json'
COMMIT_PAUSED = 4


def require_commit_authorization(candidate_id, *, owner, runtime=None):
    """Current claim-level permission, including the trusted installation source.

    No runtime means no control directory and therefore a closed gate.
    Never cache the returned authorization across a write boundary.
    """
    from dataclasses import asdict
    try:
        control_dir = runtime.control_dir
        run_protocol = runtime.run_protocol
        accept_v2 = runtime.send_protocol
        accept_v3 = runtime.listen_protocol
    except AttributeError:
        raise PlanningHoldDenied(
            '规划领取已暂停：控制配置不可用', reason='control_unavailable') from None
    authorization = require_planning_consumption(
        control_dir,
        command_id='resource-review-' + candidate_id,
        run_protocol=run_protocol,
        accept_v2=accept_v2,
        accept_v3=accept_v3)
    owner_fields = {} if owner is None else asdict(owner)
    source = tuple(owner_fields.get(key) for key in SOURCE_KEYS)
    if source not in authorization.sources:
        raise PlanningHoldDenied(
            '规划领取已暂停：来源不在授权范围内', reason='not_authorized')
    return authorization


class ReviewCommitError(ValueError):
    pass


def recorded_answer(planning_db):
    """The single recorded answer of a one-question review ledger.

    Returns (question_id, choice, event_id). The values are lookups for the
    catalog verifier, which authenticates them; they are not trusted here.
    """
    try:
        answers = planning_db.execute(
            'SELECT question_id,answer_json FROM planning_answers').fetchall()
        events = planning_db.execute('SELECT event_id FROM planning_identity_events').fetchall()
        if len(answers) != 1 or len(events) != 1:
            raise ValueError()
        choice = json.loads(answers[0]['answer_json'])['choice']
        question_id, event_id = answers[0]['question_id'], events[0]['event_id']
        if (type(choice) is not int or not 0 <= choice < len(DECISIONS)
                or not isinstance(question_id, str) or not isinstance(event_id, str)):
            raise ValueError()
    except (sqlite3.Error, ValueError, KeyError, TypeError):
        raise ReviewCommitError('exactly one recorded answer and event required') from None
    return question_id, choice, event_id


def choice_already_accepted(planning_db):
    """True when the hub already accepted a choice for the one delivered card.

    A restarted listener must then continue from the ledger instead of waiting
    for a click that has already happened and will not be delivered again.
    """
    try:
        sent = planning_db.execute(
            "SELECT card FROM planning_card_send_attempts WHERE state='delivered'").fetchall()
        if len(sent) != 1:
            return False
        if not planning_db.execute("SELECT 1 FROM sqlite_master WHERE type='table' "
                                   "AND name='lark_choice_forwarding'").fetchone():
            return False
        accepted = planning_db.execute(
            '''SELECT e.payload FROM lark_choice_evidence e JOIN lark_choice_forwarding f
               ON e.hub=f.hub AND e.app=f.app AND e.tenant=f.tenant AND e.event=f.event
               WHERE f.state='accepted' ''').fetchall()
        return any(json.loads(row['payload'])['card'] == sent[0]['card'] for row in accepted)
    except (sqlite3.Error, ValueError, KeyError, TypeError):
        return False


def _open_directory(directory):
    from resource_review_runtime import open_directory
    try:
        return open_directory(directory)
    except OSError:
        raise ReviewCommitError('attempt directory unavailable') from None


def publish_marker(directory, name, value, *, directory_fd=None, exclusive=False):
    """Durably create directory/name with exactly this JSON value.

    The complete file appears atomically or not at all. An existing marker is
    accepted only when it already holds the same value and is never replaced.
    Everything is done relative to one open directory descriptor, so the
    directory cannot be swapped for a link between the steps. Pass directory_fd
    when the caller already holds a validated descriptor.
    """
    text = json.dumps(value, ensure_ascii=False, sort_keys=True)
    own = directory_fd is None
    handle = _open_directory(directory) if own else directory_fd
    temporary = '.%s.%s.tmp' % (name, secrets.token_hex(8))
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600,
                             dir_fd=handle)
        try:
            with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
                stream.write(text)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                os.link(temporary, name, src_dir_fd=handle, dst_dir_fd=handle, follow_symlinks=False)
            except FileExistsError:
                if exclusive or read_marker(directory, name, directory_fd=handle) != value:
                    raise ReviewCommitError('conflicting marker already present') from None
            os.fsync(handle)
        finally:
            os.unlink(temporary, dir_fd=handle)
    finally:
        if own:
            os.close(handle)


def read_marker(directory, name, *, directory_fd=None):
    """Return a marker's JSON object, None when absent; raise when unreadable."""
    own = directory_fd is None
    handle = _open_directory(directory) if own else directory_fd
    try:
        try:
            descriptor = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=handle)
        except FileNotFoundError:
            return None
        except OSError:
            raise ReviewCommitError('unreadable marker') from None
        try:
            with os.fdopen(descriptor, 'r', encoding='utf-8') as stream:
                info = os.fstat(stream.fileno())
                if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid()
                        or not 0 < info.st_size <= 65536):
                    raise ReviewCommitError('a bounded regular marker with one link is required')
                value = json.loads(stream.read(65537))
        except (OSError, ValueError):
            raise ReviewCommitError('unreadable marker') from None
    finally:
        if own:
            os.close(handle)
    if type(value) is not dict:
        raise ReviewCommitError('unreadable marker')
    return value


def commit_decision(planning_db, catalog, context, scope, candidate_id, directory, *,
                    after_catalog=None, directory_fd=None, owner=None, runtime=None):
    """Record the answered choice in the catalog, then publish the completion.

    catalog must carry the trusted ResourceDecisionVerifier for planning_db.
    Returns the decided catalog item. Selection is an index entry only: it does
    not approve running the code and is not a safety or license review.

    Each write requires fresh permission. A revocation after the catalog write
    prevents completion publication; it does not undo that earlier decision.
    """
    require_commit_authorization(candidate_id, owner=owner, runtime=runtime)
    question_id, choice, event_id = recorded_answer(planning_db)
    decision = DECISIONS[choice]
    # Keep this outside the ValueError handler: preserve PlanningHoldDenied.
    require_commit_authorization(candidate_id, owner=owner, runtime=runtime)
    try:
        decided = catalog.decide(context, scope, candidate_id, decision=decision,
                                 event_id=event_id, evidence={'question_id': question_id})
    except (PermissionError, LookupError, ValueError, sqlite3.Error):
        # Unverified evidence, another event's decision or an unreadable ledger.
        raise ReviewCommitError('catalog did not accept the recorded answer') from None
    if decided.get('state') != decision:
        raise ReviewCommitError('catalog state differs from the recorded answer')
    if after_catalog is not None:
        after_catalog()   # rehearsal fault injection point; never set in production
    require_commit_authorization(candidate_id, owner=owner, runtime=runtime)
    publish_marker(directory, COMPLETION, directory_fd=directory_fd, value={
        'status': 'decision_recorded', 'resource_state': decided['state'],
        'candidate_id': candidate_id, 'execution_verified': False, 'question_sent_once': True})
    return decided


def recover_commit(directory, catalog_path, *, owner, endpoint, operator, context, scope,
                   candidate_id, catalog_actor_id='installation-owner', directory_fd=None, runtime=None):
    """Finish an answered review from its ledgers after an interrupted commit.

    Opens the review's planning ledger read-only and requires the terminal
    local state: one delivered card and a completed answer step. Trusted
    installation values (owner, endpoint, operator) come from the caller's
    protected pairing, never from the ledgers being checked.
    """
    from dataclasses import asdict
    from super_agent.resource_catalog import ResourceCatalog
    from resource_decision_bridge import ResourceDecisionVerifier
    directory = Path(directory)
    if directory.name != candidate_id:
        raise ReviewCommitError('review directory does not belong to the candidate')
    require_commit_authorization(candidate_id, owner=owner, runtime=runtime)
    with ExitStack() as stack:
        handle = directory_fd
        if handle is None:
            handle = _open_directory(directory)
            stack.callback(os.close, handle)
        info = os.stat('planning.db', dir_fd=handle, follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ReviewCommitError('planning ledger must be a regular file with one link')
        try:
            if runtime is not None and runtime.rehearsal:
                location = runtime.sqlite_path(handle, 'planning.db', directory / 'planning.db', readonly=True)
                planning = connect_database(location)
                catalog_path = stack.enter_context(runtime.sqlite_location(catalog_path))
            else:
                planning = sqlite3.connect((directory / 'planning.db').absolute().as_uri() + '?mode=ro', uri=True)
        except (sqlite3.Error, OSError, ValueError):
            raise ReviewCommitError('planning ledger unavailable') from None
        planning.row_factory = sqlite3.Row
        try:
            try:
                phases = planning.execute('SELECT phase FROM athena_active_task').fetchall()
                sends = planning.execute('SELECT state FROM planning_card_send_attempts').fetchall()
            except sqlite3.Error:
                raise ReviewCommitError('planning ledger unavailable') from None
            if (len(phases) != 1 or phases[0]['phase'] != 'completed'
                    or len(sends) != 1 or sends[0]['state'] != 'delivered'):
                raise ReviewCommitError('review is not in the answered, delivered state')
            # Validate the answer while still read-only. Recheck before even
            # constructing ResourceCatalog, whose initialization may write.
            recorded_answer(planning)
            verifier = ResourceDecisionVerifier(
                planning, owner_source=owner, endpoint=asdict(endpoint), operator_open_id=operator,
                catalog_actor_id=catalog_actor_id, catalog_tenant_id=context.tenant_id)
            require_commit_authorization(candidate_id, owner=owner, runtime=runtime)
            catalog = ResourceCatalog(catalog_path, decision_verifier=verifier)
            try:
                verifier.attach_catalog(catalog)
                return commit_decision(
                    planning, catalog, context, scope, candidate_id, directory,
                    directory_fd=handle, owner=owner, runtime=runtime)
            finally:
                catalog.close()
        finally:
            planning.close()
