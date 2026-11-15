"""Queue recovery and no-resend behaviour, on real catalog and ledger files.

The planning ledger uses the minimal columns the queue reads, like the other
tests in this directory. No SDK, hub, network or model is involved.
"""
import fcntl
import hashlib
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from super_agent.command_inbox import Source
from super_agent.knowledge import AccessContext, Scope
from super_agent.planning_identity import DecisionEndpoint
from super_agent.resource_analysis import analyze
from super_agent.resource_catalog import ResourceCatalog
from resource_decision_bridge import catalog_question
import resource_review_commit as commit
from resource_review_commit import ReviewCommitError
from resource_review_queue import pending_reviews
from resource_review_retire import retire
import resource_review_runtime as rt
import resource_review_supervisor as supervisor

OPERATOR = 'ou_owner'
SCHEMA = '''
CREATE TABLE athena_active_task(phase);
CREATE TABLE planning_card_send_attempts(state,card);
CREATE TABLE planning_questions(id,task_id,ask_json,fingerprint);
CREATE TABLE planning_answers(question_id,task_id,status,answer_json,card);
CREATE TABLE planning_identity_bindings(id,question_id,state,payload_json);
CREATE TABLE planning_identity_events(binding_id,app_id,hub_id,event_id);
CREATE TABLE planning_identity_audit(binding_id,action);
'''
FORWARDING = '''
CREATE TABLE lark_choice_evidence(hub,app,tenant,event,digest,payload);
CREATE TABLE lark_choice_forwarding(hub,app,tenant,event,state);
'''


def _analysis(command, **_):
    result = {'response': '完整分析与待核实事项', 'can_do': '在终端协助写代码', 'advantages': '开源，便于定制'}
    return subprocess.CompletedProcess(command, 0, json.dumps(
        {'status': 'SUCCESS', 'structured_output': result}), '')


def _public(repository, revision):
    """Stands in for GitHub: confirms the synthetic repository is public. No network."""
    return {'repository': {'private': False, 'visibility': 'public', 'full_name': repository}, 'readme': None, 'errors': []}


class Fixture(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        base = Path(self.temporary.name)
        self.root = base / 'resource-reviews'
        self.root.mkdir(mode=0o700)
        self.catalog_path = base / 'catalog.sqlite'
        self.scope = Scope('project', 'super-agent')
        self.context = AccessContext('owner-local', 'installation-owner', frozenset([self.scope]))
        self.owner = Source('tenant', 'hermes', 'chat', 'owner')
        self.endpoint = DecisionEndpoint(hub_id='hub', channel_id='lark', tenant_id='tenant', app_id='athena')
        self.revision = 0
        ResourceCatalog(self.catalog_path).close()

    # -- catalog -----------------------------------------------------------
    def propose(self, repository, *, analyzed=True, decided=None):
        self.revision += 1
        catalog = ResourceCatalog(self.catalog_path, decision_verifier=lambda *_: True)
        try:
            item = catalog.propose(self.context, self.scope, repository=repository,
                                   revision='%040x' % self.revision, summary='公开元数据', category='tool',
                                   license_id='Apache-2.0')
            if analyzed:
                analyze(catalog, self.context, self.scope, item['id'], binary='agy',
                        cwd=self.temporary.name, execute=_analysis, fetch_metadata=_public)
            if decided:
                catalog.decide(self.context, self.scope, item['id'], decision=decided,
                               event_id='historical-' + item['id'], evidence={})
        finally:
            catalog.close()
        return item['id']

    def legacy_duplicate(self, repository, *, analyzed=True):
        """A second candidate for a repository, as the catalog wrote them before duplicates were refused."""
        self.revision += 1
        revision = '%040x' % self.revision
        payload = json.dumps(dict(repository=repository.lower(), revision=revision, summary='公开元数据', category='tool',
                                  license_id='Apache-2.0', analysis_source='manual'), sort_keys=True)
        candidate = hashlib.sha256(('legacy' + repository + revision).encode()).hexdigest()
        database = sqlite3.connect(self.catalog_path)
        try:
            with database:
                database.execute('INSERT INTO resource_candidates VALUES (?,?,?,?,?,?)',
                                 (candidate, 'owner-local', 'project', 'super-agent', payload, 'pending'))
        finally:
            database.close()
        if analyzed:
            catalog = ResourceCatalog(self.catalog_path)
            try:
                analyze(catalog, self.context, self.scope, candidate, binary='agy', cwd=self.temporary.name,
                        execute=_analysis, fetch_metadata=_public)
            finally:
                catalog.close()
        return candidate

    def state(self, candidate):
        return self.read(lambda catalog: catalog.get(self.context, self.scope, candidate)['state'])

    def decisions(self, candidate):
        database = sqlite3.connect(self.catalog_path)
        try:
            return database.execute('SELECT event_id,decision FROM resource_decisions WHERE candidate_id=?',
                                    (candidate,)).fetchall()
        finally:
            database.close()

    def read(self, function, **arguments):
        catalog = supervisor.ReadCatalog(self.catalog_path)
        try:
            return function(catalog, **arguments)
        finally:
            catalog.db.close()

    def action(self, **arguments):
        return self.read(lambda catalog: supervisor.next_action(
            catalog, self.context, self.scope, self.root, **arguments))

    def status(self, candidate):
        return supervisor.classify(self.root / candidate, self.state(candidate))

    # -- one review directory ---------------------------------------------
    def attempt(self, candidate, *, phase='sent', send='delivered', choice=None,
                forwarding=None, card=8, operator=OPERATOR, binding='active'):
        """Create the ledger a driver would leave behind at one point in time."""
        directory = self.root / candidate
        directory.mkdir(mode=0o700)
        ask = self.read(lambda catalog: catalog_question(catalog, self.context, self.scope, candidate))
        database = sqlite3.connect(directory / 'planning.db')
        database.executescript(SCHEMA)
        database.execute('INSERT INTO athena_active_task VALUES (?)', (phase,))
        if send:
            database.execute('INSERT INTO planning_card_send_attempts VALUES (?,?)', (send, card))
        database.execute('INSERT INTO planning_questions VALUES (?,?,?,?)', ('q', 'task', json.dumps(ask), 'rev'))
        grant = dict(owner=asdict(self.owner), endpoint=asdict(self.endpoint), operator_open_id=OPERATOR,
                     question_id='q', task_id='task', card=card, revision='rev')
        database.execute('INSERT INTO planning_identity_bindings VALUES (?,?,?,?)',
                         ('b', 'q', binding, json.dumps(grant)))
        if choice is not None:
            answer = {'choice': choice, 'text': None, 'options': ask['options'], 'by': operator, 'card': card}
            database.execute('INSERT INTO planning_answers VALUES (?,?,?,?,?)',
                             ('q', 'task', 'decision_recorded', json.dumps(answer), card))
            database.execute('INSERT INTO planning_identity_events VALUES (?,?,?,?)', ('b', 'athena', 'hub', 'event-' + candidate[:12]))
            database.execute('INSERT INTO planning_identity_audit VALUES (?,?)', ('b', 'answer_consumed'))
        if forwarding:
            database.executescript(FORWARDING)
            database.execute('INSERT INTO lark_choice_evidence VALUES (?,?,?,?,?,?)',
                             ('hub', 'athena', 'tenant', 'event-' + candidate[:12], 'd', json.dumps({'card': card, 'choice': 0})))
            database.execute('INSERT INTO lark_choice_forwarding VALUES (?,?,?,?,?)',
                             ('hub', 'athena', 'tenant', 'event-' + candidate[:12], forwarding))
        database.commit()
        database.close()
        return directory

    def commit_runtime(self, candidate):
        """Explicit claim permission for tests of the separate evidence verifier."""
        control = Path(self.temporary.name) / 'control'
        control.mkdir(mode=0o700, exist_ok=True)
        now = datetime.now(timezone.utc).replace(microsecond=0)
        timestamp = lambda value: value.strftime('%Y-%m-%dT%H:%M:%SZ')
        document = {
            'mode': 'run', 'protocol': 1, 'consume_real_tasks': True,
            'send_questions': False, 'listen_lark': False,
            'hub_url': 'http://127.0.0.1:3350',
            'authorization': {
                'id': 'recovery-test', 'granted_by': 'test-operator',
                'granted_at': timestamp(now - timedelta(minutes=1)),
                'expires_at': timestamp(now + timedelta(minutes=30)),
                'sources': [asdict(self.owner)],
                'command_ids': ['resource-review-' + candidate],
            },
        }
        from tests.run_control import write_control   # under the exclusive control lock, which creates control.lock as operators have it
        write_control(control, document)
        # Test-only gate values; plain temporary SQLite paths need no confined VFS.
        return SimpleNamespace(
            rehearsal=False, control_dir=control, run_protocol=True,
            send_protocol=False, listen_protocol=False)

    def recover(self, candidate):
        return commit.recover_commit(self.root / candidate, self.catalog_path, owner=self.owner,
                                     endpoint=self.endpoint, operator=OPERATOR, context=self.context,
                                     scope=self.scope, candidate_id=candidate,
                                     runtime=self.commit_runtime(candidate))


class CommitRecoveryTests(Fixture):
    def test_each_choice_is_recorded_with_completion(self):
        for choice, expected in enumerate(('selected', 'rejected', 'deferred')):
            candidate = self.propose('owner/repo-%d' % choice)
            self.attempt(candidate, phase='completed', choice=choice)
            self.assertEqual(self.status(candidate), 'commit')
            self.assertEqual(self.recover(candidate)['state'], expected)
            self.assertEqual(self.state(candidate), expected)
            self.assertEqual(self.status(candidate), 'done')
            marker = commit.read_marker(self.root / candidate, commit.COMPLETION)
            self.assertEqual((marker['resource_state'], marker['execution_verified']), (expected, False))

    def test_repeating_the_commit_changes_nothing(self):
        candidate = self.propose('owner/repo')
        directory = self.attempt(candidate, phase='completed', choice=0)
        first = self.recover(candidate)
        marker = (directory / commit.COMPLETION).read_bytes()
        self.assertEqual(self.recover(candidate), first)
        self.assertEqual(self.decisions(candidate), [('event-' + candidate[:12], 'selected')])
        self.assertEqual((directory / commit.COMPLETION).read_bytes(), marker)
        # commit-intent.json: written durably before the catalog transaction (resource_review_commit.commit_decision).
        self.assertEqual(sorted(path.name for path in directory.iterdir()), ['commit-intent.json', 'completion.json', 'planning.db'])

    def test_crash_between_catalog_write_and_completion_is_finished_later(self):
        candidate = self.propose('owner/repo')
        self.attempt(candidate, phase='completed', choice=0)
        original = commit.publish_marker

        def lose_the_completion(directory, name, value, **kwargs):   # the intent is written; power is lost before the completion
            if name == commit.COMPLETION:
                raise OSError('power loss')
            return original(directory, name, value, **kwargs)
        with mock.patch.object(commit, 'publish_marker', side_effect=lose_the_completion):
            with self.assertRaises(OSError):
                self.recover(candidate)
        # The catalog holds the decision, the marker is missing: not done, not lost.
        self.assertEqual(self.state(candidate), 'selected')
        self.assertEqual(self.status(candidate), 'commit')
        self.assertEqual(self.action(), ('commit', candidate))
        self.recover(candidate)
        self.assertEqual(self.status(candidate), 'done')
        self.assertEqual(self.decisions(candidate), [('event-' + candidate[:12], 'selected')])

    def test_recovery_never_writes_the_planning_ledger(self):
        candidate = self.propose('owner/repo')
        directory = self.attempt(candidate, phase='completed', choice=1)
        before = (directory / 'planning.db').read_bytes()
        self.recover(candidate)
        self.assertEqual((directory / 'planning.db').read_bytes(), before)

    def test_unanswered_or_unsent_review_is_refused(self):
        for index, arguments in enumerate((dict(phase='sent'), dict(phase='completed', send='attempted', choice=0),
                                           dict(phase='answer_attempted', choice=0), dict(phase='completed'))):
            candidate = self.propose('owner/repo-%d' % index)
            directory = self.attempt(candidate, **arguments)
            with self.assertRaises(ReviewCommitError):
                self.recover(candidate)
            self.assertEqual(self.state(candidate), 'pending')
            self.assertFalse((directory / commit.COMPLETION).exists())

    def test_answer_without_trusted_evidence_is_refused(self):
        for index, arguments in enumerate((dict(binding='revoked'), dict(operator='ou_stranger'))):
            candidate = self.propose('owner/repo-%d' % index)
            directory = self.attempt(candidate, phase='completed', choice=0, **arguments)
            with self.assertRaises(ReviewCommitError):
                self.recover(candidate)
            self.assertEqual((self.state(candidate), self.decisions(candidate)), ('pending', []))
            self.assertFalse((directory / commit.COMPLETION).exists())

    def test_decision_from_another_event_is_not_overwritten(self):
        candidate = self.propose('owner/repo')
        directory = self.attempt(candidate, phase='completed', choice=0)
        catalog = ResourceCatalog(self.catalog_path, decision_verifier=lambda *_: True)
        catalog.decide(self.context, self.scope, candidate, decision='rejected', event_id='other', evidence={})
        catalog.close()
        with self.assertRaises(ReviewCommitError):
            self.recover(candidate)
        self.assertEqual(self.decisions(candidate), [('other', 'rejected')])
        self.assertFalse((directory / commit.COMPLETION).exists())

    def test_directory_of_another_candidate_is_refused(self):
        candidate, other = self.propose('owner/one'), self.propose('owner/two')
        self.attempt(candidate, phase='completed', choice=0)
        with self.assertRaises(ReviewCommitError):
            commit.recover_commit(self.root / candidate, self.catalog_path, owner=self.owner,
                                  endpoint=self.endpoint, operator=OPERATOR, context=self.context,
                                  scope=self.scope, candidate_id=other)
        self.assertEqual(self.state(other), 'pending')


class MarkerTests(Fixture):
    def test_marker_is_complete_never_replaced_and_leaves_no_temporary_file(self):
        directory = self.root / ('a' * 64)
        directory.mkdir(mode=0o700)
        commit.publish_marker(directory, commit.COMPLETION, {'status': 'x', 'n': 1})
        commit.publish_marker(directory, commit.COMPLETION, {'n': 1, 'status': 'x'})
        with self.assertRaises(ReviewCommitError):
            commit.publish_marker(directory, commit.COMPLETION, {'status': 'y', 'n': 1})
        self.assertEqual(commit.read_marker(directory, commit.COMPLETION), {'status': 'x', 'n': 1})
        self.assertEqual([path.name for path in directory.iterdir()], [commit.COMPLETION])
        self.assertEqual((directory / commit.COMPLETION).stat().st_mode & 0o777, 0o600)

    def test_interrupted_write_leaves_no_marker(self):
        directory = self.root / ('a' * 64)
        directory.mkdir(mode=0o700)
        with mock.patch.object(commit.os, 'link', side_effect=OSError('interrupted')):
            with self.assertRaises(OSError):
                commit.publish_marker(directory, commit.COMPLETION, {'status': 'x'})
        self.assertIsNone(commit.read_marker(directory, commit.COMPLETION))
        self.assertEqual(list(directory.iterdir()), [])

    def test_damaged_or_linked_marker_blocks(self):
        candidate = self.propose('owner/repo')
        directory = self.attempt(candidate, phase='completed', choice=0)
        (directory / commit.COMPLETION).write_text('{"status": "decision_rec')
        self.assertEqual(self.status(candidate), 'blocked')
        (directory / commit.COMPLETION).unlink()
        outside = Path(self.temporary.name) / 'outside.json'
        outside.write_text(json.dumps({'candidate_id': candidate, 'status': 'decision_recorded',
                                       'resource_state': 'pending'}))
        os.symlink(outside, directory / commit.COMPLETION)
        self.assertEqual(self.status(candidate), 'blocked')


class AcceptedChoiceTests(Fixture):
    def _database(self, candidate):
        database = sqlite3.connect(self.root / candidate / 'planning.db')
        database.row_factory = sqlite3.Row
        self.addCleanup(database.close)
        return database

    def test_only_an_accepted_choice_on_the_delivered_card_counts(self):
        cases = [(dict(forwarding='accepted'), True), (dict(forwarding='attempted'), False),
                 (dict(), False), (dict(forwarding='accepted', send='attempted'), False)]
        for index, (arguments, expected) in enumerate(cases):
            candidate = self.propose('owner/repo-%d' % index)
            self.attempt(candidate, **arguments)
            self.assertIs(commit.choice_already_accepted(self._database(candidate)), expected, arguments)

    def test_choice_on_another_card_does_not_count(self):
        candidate = self.propose('owner/repo')
        self.attempt(candidate, forwarding='accepted')
        database = self._database(candidate)
        database.execute('UPDATE planning_card_send_attempts SET card=9')
        self.assertIs(commit.choice_already_accepted(database), False)


class QueueOrderTests(Fixture):
    def test_idle_then_exactly_one_send(self):
        self.assertEqual(self.action(), ('idle', None))
        self.propose('owner/unanalyzed', analyzed=False)
        self.assertEqual(self.action(), ('idle', None))
        first, second = sorted([self.propose('owner/one'), self.propose('owner/two')])
        self.assertEqual(self.action(), ('send', first))
        self.assertEqual(len(self.read(pending_reviews, context=self.context, scope=self.scope,
                                       state_root=self.root, limit=1)), 1)

    def test_delivered_card_is_listened_for_again_and_nothing_else_is_sent(self):
        first, second = sorted([self.propose('owner/one'), self.propose('owner/two')])
        self.attempt(first)
        # Listener timeout and restart leave the ledger as it was: every cycle
        # resumes the same card. The waiting candidate is not sent meanwhile.
        for _ in range(3):
            self.assertEqual(self.action(), ('resume', first))

    def test_click_accepted_before_restart_still_resumes_without_send(self):
        candidate = self.propose('owner/one')
        self.attempt(candidate, forwarding='accepted')
        self.assertEqual(self.action(), ('resume', candidate))

    def test_unknown_outcomes_block_the_whole_queue(self):
        cases = [dict(send='attempted'), dict(send=None), dict(phase='send_attempted'),
                 dict(forwarding='attempted'), dict(phase='answer_attempted', choice=0),
                 dict(phase='sent', choice=0)]
        for index, arguments in enumerate(cases):
            with self.subTest(arguments):
                self.setUp()
                first, second = sorted([self.propose('owner/one'), self.propose('owner/two')])
                self.attempt(first, **arguments)
                self.assertEqual(self.status(first), 'blocked')
                self.assertEqual(self.action(), ('blocked', first))
                self.temporary.cleanup()

    def test_directory_without_ledger_blocks_and_is_never_requeued(self):
        first, second = sorted([self.propose('owner/one'), self.propose('owner/two')])
        (self.root / first).mkdir(mode=0o700)
        self.assertEqual(self.action(), ('blocked', first))
        ready = self.read(pending_reviews, context=self.context, scope=self.scope, state_root=self.root)
        self.assertEqual([item['candidate_id'] for item in ready], [second])

    def test_answered_review_is_committed_then_the_next_card_goes_out(self):
        first, second = sorted([self.propose('owner/one'), self.propose('owner/two')])
        self.attempt(first, phase='completed', choice=2)
        self.assertEqual(self.action(), ('commit', first))
        self.assertEqual(self.action(failures={('commit', first): 1}), ('blocked', first))
        self.recover(first)
        self.assertEqual(self.action(), ('send', second))

    def test_two_unresolved_attempts_block(self):
        first, second = self.propose('owner/one'), self.propose('owner/two')
        self.attempt(first)
        self.attempt(second)
        self.assertEqual(self.action(), ('blocked', None))

    def test_unknown_directory_and_loose_permissions_block(self):
        candidate = self.propose('owner/one')
        (self.root / ('f' * 64)).mkdir(mode=0o700)
        self.assertEqual(self.action(), ('blocked', None))
        (self.root / ('f' * 64)).rmdir()
        directory = self.attempt(candidate)
        directory.chmod(0o755)
        self.assertEqual(self.status(candidate), 'blocked')

    def test_non_candidate_entries_are_ignored(self):
        candidate = self.propose('owner/one')
        (self.root / 'supervisor.lock').write_text('')
        self.assertEqual(self.action(), ('send', candidate))

    def test_driver_commands_have_no_resend_mode(self):
        driver, candidate = Path('/srv/driver.py'), 'a' * 64
        production = rt.Runtime(rt.PRODUCTION_ROOT, rt.PRODUCTION_CATALOG, rt.PRODUCTION_HUB_URL,
                                Path('/root/workspace/athena-runtime/hub/hub.db'), False)
        flags = {'send': [], 'resume': ['--resume-sent'], 'commit': ['--recover-commit'], 'unsent': ['--send-unsent']}
        for action, expected in flags.items():
            command = supervisor.child_command(driver, action, candidate, production)
            self.assertEqual(command[1:4], [str(driver), '--candidate', candidate])
            self.assertEqual(command[4:4 + len(expected)], expected)
            self.assertEqual('--hub-db' in command, action in ('send', 'unsent'), action)
            self.assertNotIn('--rehearsal', command)
        for action in ('send', 'unsent'):
            with self.assertRaises(ValueError):
                supervisor.child_command(driver, action, candidate, rt.Runtime(
                    production.root, production.catalog, production.hub_url, None, False))
        for action in ('blocked', 'idle', 'retired', 'done', 'resend'):
            with self.assertRaises(ValueError):
                supervisor.child_command(driver, action, candidate, production)

    def test_children_get_the_same_rehearsal_layout(self):
        rehearsal = rt.Runtime(Path('/tmp/r/run'), Path('/tmp/r/catalog.sqlite'), 'http://127.0.0.1:4555',
                               Path('/tmp/r/hub/hub.db'), True, 5, 'before-marker')
        command = supervisor.child_command(Path('/srv/driver.py'), 'unsent', 'a' * 64, rehearsal)
        self.assertEqual(command[command.index('--runtime-root') + 1], '/tmp/r/run')
        self.assertEqual(command[command.index('--hub-url') + 1], 'http://127.0.0.1:4555')
        self.assertEqual(command[command.index('--rehearsal-fault') + 1], 'before-marker')
        self.assertEqual(command[command.index('--listen-seconds') + 1], '5')
        self.assertIn('--rehearsal', command)


class UnsentExhaustionTests(Fixture):
    """The retry count lives in the attempt directory, so no restart can reset it."""

    def unsent_attempt(self, candidate, failures=0):
        directory = self.root / candidate
        directory.mkdir(mode=0o700)
        database = sqlite3.connect(directory / 'planning.db')
        database.executescript(
            'CREATE TABLE athena_active_task(phase);CREATE TABLE planning_card_send_attempts(state);'
            'CREATE TABLE planning_answers(value);CREATE TABLE planning_identity_bindings(id);')
        database.execute("INSERT INTO athena_active_task VALUES ('question_acknowledged')")
        database.commit()
        database.close()
        for number in range(1, failures + 1):
            commit.publish_marker(directory, 'unsent-failure-%d.json' % number,
                                  {'candidate_id': candidate, 'failure': number, 'exit_code': 3})
        return directory

    def test_retries_are_available_until_three_failures_are_on_record(self):
        for failures, expected in ((0, 'unsent'), (1, 'unsent'), (2, 'unsent'), (3, 'blocked'), (4, 'blocked')):
            with self.subTest(failures=failures):
                self.setUp()
                candidate = self.propose('owner/one')
                self.unsent_attempt(candidate, failures)
                self.assertEqual(self.status(candidate), expected)
                self.assertEqual(self.action(), (expected, candidate))

    def test_malformed_names_and_nonregular_files_block_instead_of_resetting_count(self):
        candidate = self.propose('owner/one')
        directory = self.unsent_attempt(candidate, 2)
        (directory / 'unsent-failure-x.json').write_text('{}')
        (directory / 'unsent-failure-3.json.bak').write_text('{}')
        (directory / 'unsent-failure-9.json').symlink_to(directory / 'planning.db')
        (directory / 'unsent-failure-5.json').mkdir()
        self.assertEqual(self.status(candidate), 'blocked')

    def test_an_exhausted_attempt_stays_blocked_in_a_fresh_supervisor_process(self):
        candidate = self.propose('owner/one')
        self.unsent_attempt(candidate, 3)
        # No in-memory failure counts at all: a new process knows only the directory.
        self.assertEqual(self.action(failures={}), ('blocked', candidate))
        self.assertEqual(self.action(failures=None), ('blocked', candidate))


class SettledRepositoryTests(Fixture):
    def test_decided_candidate_is_never_queued_again(self):
        # The historical one-card review left no queue directory behind.
        old = self.propose('google-gemini/gemini-cli', decided='selected')
        self.assertEqual(self.action(), ('idle', None))
        self.assertFalse((self.root / old).exists())

    def test_new_revision_of_accepted_or_refused_repository_is_not_queued(self):
        self.propose('google-gemini/gemini-cli', decided='selected')
        self.propose('owner/refused', decided='rejected')
        # The catalog no longer creates these; rows written before that are still never carded.
        self.legacy_duplicate('Google-Gemini/Gemini-CLI')
        self.legacy_duplicate('owner/refused')
        self.assertEqual(self.action(), ('idle', None))

    def test_new_revisions_through_the_catalog_add_no_candidate_and_no_card(self):
        self.propose('google-gemini/gemini-cli', decided='selected')
        self.propose('owner/refused', decided='rejected')
        self.assertEqual(self.propose('Google-Gemini/Gemini-CLI', analyzed=False),
                         self.propose('https://github.com/google-gemini/gemini-cli.git', analyzed=False))
        self.propose('owner/refused', analyzed=False)
        self.assertEqual(self.action(), ('idle', None))

    def test_duplicate_pending_candidates_of_one_repository_get_one_card(self):
        first = self.propose('owner/twice')
        second = self.legacy_duplicate('owner/twice')
        action, candidate = self.action()
        self.assertEqual(action, 'send')
        self.assertIn(candidate, (first, second))
        self.assertEqual(len(self.read(pending_reviews, context=self.context, scope=self.scope,
                                       state_root=self.root, limit=10)), 1)

    def test_a_duplicate_is_not_carded_while_its_twin_has_a_card_out(self):
        first = self.propose('owner/twice')
        self.attempt(first, send='delivered')
        self.legacy_duplicate('owner/twice')
        other = self.propose('owner/other')
        queued = self.read(pending_reviews, context=self.context, scope=self.scope, state_root=self.root)
        self.assertEqual([item['candidate_id'] for item in queued], [other])
        self.assertEqual(self.action(), ('resume', first))   # the card that is out comes first; no second card for the twin

    def test_new_revision_of_deferred_repository_may_be_asked_later(self):
        self.propose('owner/later', decided='deferred')
        newer = self.propose('owner/later')
        self.assertEqual(self.action(), ('send', newer))

    def test_candidate_set_that_never_ends_fails_closed(self):
        candidate = self.propose('owner/one')
        full_page = [{'repository': 'owner/r%d' % index, 'state': 'selected'} for index in range(100)]
        catalog = supervisor.ReadCatalog(self.catalog_path)
        self.addCleanup(catalog.db.close)
        with mock.patch.object(catalog, 'search', return_value=full_page):
            with self.assertRaises(ValueError):
                pending_reviews(catalog, self.context, self.scope, self.root)
            self.assertEqual(supervisor.next_action(catalog, self.context, self.scope, self.root), ('blocked', None))
        self.assertEqual(self.action(), ('send', candidate))

    def test_catalog_that_cannot_page_fails_closed(self):
        class NoPaging:
            def search(self, context, scope, *, state, limit):
                return [{'id': 'x', 'state': state, 'repository': 'owner/r%d' % index} for index in range(limit)]
        with self.assertRaises(ValueError):
            pending_reviews(NoPaging(), self.context, self.scope, self.root)

    def test_ready_candidate_beyond_the_first_page_is_found(self):
        candidates = [self.propose('owner/r%d' % index, analyzed=False) for index in range(101)]
        last = sorted(candidates)[-1]
        catalog = ResourceCatalog(self.catalog_path)
        try:
            analyze(catalog, self.context, self.scope, last, binary='agy', cwd=self.temporary.name, execute=_analysis,
                    fetch_metadata=_public)
        finally:
            catalog.close()
        self.assertEqual(self.action(), ('send', last))
        # Once its directory exists the same pending set is no longer ready, and not "idle by accident".
        self.attempt(last)
        self.assertEqual(self.action(), ('resume', last))

    def test_settled_repository_beyond_the_first_page_still_blocks_a_new_revision(self):
        settled = [self.propose('owner/r%d' % index, decided='selected') for index in range(101)]
        newest = self.legacy_duplicate('owner/r%d' % 100)   # a duplicate of the repository that sorts anywhere
        fresh = self.propose('owner/fresh')
        self.assertEqual(self.action(), ('send', fresh))
        self.assertEqual(self.state(newest), 'pending')


class RetireTests(Fixture):
    def setUp(self):
        super().setUp()
        (Path(self.temporary.name) / 'state').mkdir(mode=0o700)

    def _retire(self, candidate, **arguments):
        arguments = {'operator': 'owner', 'evidence': '飞书会话中没有这张卡片', **arguments}
        return self.read(lambda catalog: retire(catalog, self.context, self.scope, self.root,
                                                candidate, **arguments))

    def test_blocked_attempt_is_closed_and_the_queue_moves_on_without_resend(self):
        first, second = sorted([self.propose('owner/one'), self.propose('owner/two')])
        directory = self.attempt(first, send='attempted')
        ledger = (directory / 'planning.db').read_bytes()
        self.assertEqual(self.action(), ('blocked', first))
        marker = self._retire(first)
        self.assertEqual((marker['status'], marker['resource_state_at_retirement']), ('retired_no_resend', 'pending'))
        self.assertEqual(self.status(first), 'retired')
        self.assertEqual(self.action(), ('send', second))
        # Evidence is kept, the catalog is untouched, the candidate is not requeued.
        self.assertEqual((directory / 'planning.db').read_bytes(), ledger)
        self.assertEqual(self.state(first), 'pending')
        ready = self.read(pending_reviews, context=self.context, scope=self.scope, state_root=self.root)
        self.assertNotIn(first, [item['candidate_id'] for item in ready])

    def test_only_blocked_attempts_may_be_retired(self):
        waiting, answered, absent = self.propose('owner/one'), self.propose('owner/two'), self.propose('owner/three')
        self.attempt(waiting)
        self.attempt(answered, phase='completed', choice=0)
        for candidate in (waiting, answered, absent, '../escape'):
            with self.assertRaises(ReviewCommitError):
                self._retire(candidate)
        self.recover(answered)
        with self.assertRaises(ReviewCommitError):
            self._retire(answered)
        self.assertEqual(sorted(path.name for path in (self.root / waiting).iterdir()), ['planning.db'])

    def test_retirement_needs_operator_and_evidence_and_happens_once(self):
        candidate = self.propose('owner/one')
        self.attempt(candidate, send='attempted')
        for arguments in (dict(operator=''), dict(evidence='   '), dict(evidence='x' * 2001), dict(operator='a\x00b')):
            with self.assertRaises(ReviewCommitError):
                self._retire(candidate, **arguments)
        self.assertEqual(self.status(candidate), 'blocked')
        self._retire(candidate)
        with self.assertRaises(ReviewCommitError):
            self._retire(candidate, evidence='second opinion')

    def _hold(self, path):
        stream = open(path, 'w')
        self.addCleanup(stream.close)
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return stream

    def test_retire_needs_both_the_supervisor_and_the_sender_to_be_idle(self):
        candidate = self.propose('owner/one')
        directory = self.attempt(candidate, phase='send_attempted', send='attempted')
        for held in (self.root / 'supervisor.lock', Path(self.temporary.name) / 'state' / 'listener.lock'):
            with self.subTest(held=held.name):
                stream = self._hold(held)
                with self.assertRaises(ReviewCommitError) as raised:
                    self._retire(candidate)
                self.assertIn('running', str(raised.exception))
                self.assertFalse((directory / commit.RETIREMENT).exists())
                fcntl.flock(stream, fcntl.LOCK_UN)
        self._retire(candidate)
        self.assertEqual(self.status(candidate), 'retired')

    def test_retire_does_not_invent_the_runtime_layout(self):
        candidate = self.propose('owner/one')
        self.attempt(candidate, send='attempted')
        (Path(self.temporary.name) / 'state').rmdir()
        with self.assertRaises(ReviewCommitError):
            self._retire(candidate)
        self.assertFalse((self.root / candidate / commit.RETIREMENT).exists())

    def test_completion_and_retirement_together_block(self):
        candidate = self.propose('owner/one')
        directory = self.attempt(candidate, send='attempted')
        self._retire(candidate)
        commit.publish_marker(directory, commit.COMPLETION, {'candidate_id': candidate})
        self.assertEqual(self.status(candidate), 'blocked')


if __name__ == '__main__':
    unittest.main()
