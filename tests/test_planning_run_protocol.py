"""RUN v1 (docs/planning-run-protocol.md): two default-off gates, exact authorization, revocation, races.

Synthetic data and temporary directories only. Nothing here enables anything outside the test process.
"""
import ast
import contextlib
import copy
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

from run_control import HOLD, run_document, write_control
from super_agent import athena_planning_entry as entry
from super_agent import planning_hold
from super_agent.command_inbox import Intent, Source
from super_agent.first_module import PlanningClaimPaused, PlanningError, PlanningIntake

ROOT = Path(__file__).resolve().parent.parent
NOW = 1_800_000_000.0   # a fixed instant for the injected clock
OWNER = Source('tenant', 'app', 'chat', 'owner')
OTHER = Source('tenant', 'app', 'chat', 'other')


class Clock:
    def __init__(self, value=NOW):
        self.value = value

    def __call__(self):
        return self.value


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        os.chmod(self.root, 0o700)
        self.control = self.root / 'control'
        self.control.mkdir(mode=0o700)
        self.database = self.root / 'planning.sqlite'
        self.clock = Clock()
        self.intake = self.open()
        for number in (1, 2, 3):
            self.accept(number, OWNER)
        self.accept(9, OTHER)

    def open(self, **options):
        options = dict(allowed_sources=[OWNER, OTHER], control_dir=self.control, run_protocol=True, clock=self.clock, **options)
        module = PlanningIntake(self.database, **options)
        self.addCleanup(module.close)
        return module

    def accept(self, number, source):
        self.intake.accept_intent(Intent('command-%d' % number, source, 'message-%d' % number, 'synthetic request %d' % number))

    def grant(self, commands=('command-1',), sources=(OWNER,), **options):
        options.setdefault('granted_at', NOW - 60)
        write_control(self.control, run_document(commands, sources, **options))

    def snapshot(self, module=None):
        db = (module or self.intake).db
        return tuple(tuple(tuple(row) for row in db.execute('SELECT * FROM ' + table + ' ORDER BY 1'))
                     for table in ('planning_intake', 'planning_intake_audit', 'planning_claim_authorizations'))

    def refused(self, reason, command='command-1', module=None, key='worker'):
        module = module or self.intake
        before = self.snapshot(module)
        with self.assertRaises(PlanningClaimPaused) as caught:
            module.claim_for_planning(command, claim_id=key)
        self.assertEqual(caught.exception.reason, reason)
        self.assertEqual(self.snapshot(module), before)
        self.assertFalse(module.db.in_transaction)


class AuthorizedClaimTests(Base):
    def test_an_authorized_claim_succeeds_and_is_recorded(self):
        self.grant()
        request = self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual((request.state, request.claim_id), ('planning_claimed', 'worker'))
        self.assertEqual([event['event'] for event in self.intake.audit('command-1')], ['intent_accepted', 'planning_claimed'])
        rows = self.intake.db.execute('SELECT task_id,command_id,authorization_id FROM planning_claim_authorizations').fetchall()
        self.assertEqual([tuple(row) for row in rows], [(request.task_id, 'command-1', 'auth-1')])

    def test_only_the_named_command_is_claimed(self):
        self.grant(commands=('command-1',))
        self.refused('not_authorized', 'command-2')
        self.assertEqual(self.intake.get('command-2').state, 'awaiting_planning')

    def test_only_the_named_source_is_claimed(self):
        self.grant(commands=('command-9',), sources=(OWNER,))
        self.refused('not_authorized', 'command-9')
        self.grant(commands=('command-9',), sources=(OWNER, OTHER))
        self.assertEqual(self.intake.claim_for_planning('command-9', claim_id='worker').state, 'planning_claimed')

    def test_a_star_is_an_ordinary_string_not_a_wildcard(self):
        self.grant(commands=('*',))
        self.refused('not_authorized', 'command-1')

    def test_the_same_key_reads_back_and_another_key_cannot_take_over(self):
        self.grant()
        first = self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='worker'), first)
        with self.assertRaises(PlanningError):
            self.intake.claim_for_planning('command-1', claim_id='other-worker')
        self.assertEqual(len(self.intake.audit('command-1')), 2)
        self.assertEqual(self.intake.db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 1)

    def test_an_authorization_for_one_command_does_not_leak_to_the_next_claim(self):
        self.grant(commands=('command-1', 'command-2'))
        self.intake.claim_for_planning('command-1', claim_id='a')
        self.grant(commands=('command-2',), authorization_id='auth-2')
        self.refused('not_authorized', 'command-3')
        self.assertEqual(self.intake.claim_for_planning('command-2', claim_id='b').state, 'planning_claimed')
        ledger = self.intake.db.execute('SELECT command_id,authorization_id FROM planning_claim_authorizations ORDER BY command_id').fetchall()
        self.assertEqual([tuple(row) for row in ledger], [('command-1', 'auth-1'), ('command-2', 'auth-2')])


class GateTests(Base):
    def test_the_code_gate_is_off_by_default_and_refuses_a_valid_run_document(self):
        self.grant()
        default = PlanningIntake(self.database, allowed_sources=[OWNER, OTHER], control_dir=self.control, clock=self.clock)
        self.addCleanup(default.close)
        self.assertIs(default.run_protocol, False)
        self.refused('control_unavailable', module=default)
        self.assertEqual(self.intake.get('command-1').state, 'awaiting_planning')

    def test_the_code_gate_must_be_a_boolean(self):
        for bad in (1, 'yes', None, 0):
            with self.subTest(bad=bad), self.assertRaises(PlanningError):
                PlanningIntake(self.root / 'x.sqlite', allowed_sources=[OWNER], run_protocol=bad)

    def test_hold_still_refuses_with_the_gate_on(self):
        write_control(self.control, HOLD)
        self.refused('hold')

    def test_a_missing_control_directory_or_file_refuses(self):
        self.refused('control_unavailable')   # no control.json yet
        module = self.open()
        module.control_dir = None
        self.refused('control_unavailable', module=module)

    def test_no_environment_variable_or_deployed_entry_turns_the_code_gate_on(self):
        self.grant()
        with mock.patch.dict(os.environ, {'SUPER_AGENT_RUN_PROTOCOL': '1', 'RUN_PROTOCOL': '1', 'PLANNING_RUN': '1'}):
            default = PlanningIntake(self.database, allowed_sources=[OWNER, OTHER], control_dir=self.control, clock=self.clock)
            self.addCleanup(default.close)
            self.refused('control_unavailable', module=default)
        # Static scan: nothing in the shipped code turns the gate on. run_protocol may only be forwarded (the instance's own value,
        # or a parameter of the same name), never set to a constant, and every parameter of that name defaults to False.
        # Reviewed exception: the synthetic protected-runtime verification writes its own RUN authorization into a
        # TemporaryDirectory and turns the gate on only there; it is a harness that imports tests.run_control, not a deployed entry.
        reviewed_harnesses = {'tools/verify_protected_runtime.py'}
        offenders = []
        for path in sorted((ROOT / 'super_agent').rglob('*.py')) + sorted((ROOT / 'tools').rglob('*.py')):
            if str(path.relative_to(ROOT)) in reviewed_harnesses:
                self.assertIn('TemporaryDirectory', path.read_text(encoding='utf-8'))
                self.assertIn('tests.run_control', path.read_text(encoding='utf-8'))
                continue
            tree = ast.parse(path.read_text(encoding='utf-8'))
            # A module-level code-gate constant may be forwarded only if it is assigned exactly once, at module level, to False,
            # and nothing else in the file rebinds it (hermes_service.HANDOFF_RUN_PROTOCOL, docs/hermes-delivery-hold.md).
            constants = set()
            for statement in tree.body:
                if (isinstance(statement, ast.Assign) and len(statement.targets) == 1 and isinstance(statement.targets[0], ast.Name)
                        and statement.targets[0].id.endswith('_RUN_PROTOCOL') and isinstance(statement.value, ast.Constant)
                        and statement.value.value is False):
                    constants.add(statement.targets[0].id)
            for name in list(constants):
                bindings = [n for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id == name and not isinstance(n.ctx, ast.Load)]
                rebound = [n for n in ast.walk(tree) if isinstance(n, (ast.Global, ast.Nonlocal)) and name in n.names]
                if len(bindings) != 1 or rebound:
                    constants.discard(name)
                    offenders.append('%s rebinds %s' % (path.relative_to(ROOT), name))
            for node in ast.walk(tree):
                forwarded = (isinstance(node, ast.keyword) and node.arg == 'run_protocol'
                             and not (isinstance(node.value, ast.Attribute) and node.value.attr == 'run_protocol')
                             and not (isinstance(node.value, ast.Name) and node.value.id in {'run_protocol'} | constants))
                assigned = (isinstance(node, ast.Assign) and path.name != 'first_module.py'
                            and any(isinstance(t, ast.Attribute) and t.attr == 'run_protocol' for t in node.targets))
                if forwarded or assigned:
                    offenders.append('%s:%d' % (path.relative_to(ROOT), node.lineno))
                if isinstance(node, ast.FunctionDef):
                    arguments = node.args
                    names = [a.arg for a in arguments.kwonlyargs] + [a.arg for a in arguments.args]
                    defaults = list(arguments.kw_defaults) + [None] * (len(arguments.args) - len(arguments.defaults)) + list(arguments.defaults)
                    for name, default in zip(names, defaults):
                        if name == 'run_protocol' and not (isinstance(default, ast.Constant) and default.value is False):
                            offenders.append('%s:%d default' % (path.relative_to(ROOT), node.lineno))
        self.assertEqual(offenders, [])

    def test_the_athena_entry_and_the_strict_validator_still_reject_a_run_document(self):
        self.grant()
        with self.assertRaises(ValueError):
            planning_hold.load_control(self.control)
        with mock.patch('sys.argv', ['athena-planning', '--control-dir', str(self.control)]), \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(entry.main(), 1)

    def test_the_state_command_classifies_without_writing(self):
        before = (self.control / 'control.json').read_bytes() if (self.control / 'control.json').exists() else None
        write_control(self.control, HOLD)
        self.assertEqual(planning_hold.classify(self.control), 'hold')
        self.grant()
        self.assertEqual(planning_hold.classify(self.control, now=NOW), 'run_disabled')
        self.assertEqual(planning_hold.classify(self.control, run_protocol=True, now=NOW), 'run_authorized')
        self.assertEqual(planning_hold.classify(self.control, run_protocol=True, now=NOW + 7200), 'run_expired')
        (self.control / 'control.json').write_text('{')
        self.assertEqual(planning_hold.classify(self.control, run_protocol=True), 'invalid')
        done = subprocess.run([sys.executable, '-m', 'super_agent.planning_hold', '--control-dir', str(self.control)],
                              cwd=ROOT, capture_output=True, text=True, env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'})
        self.assertEqual((done.returncode, done.stdout.strip()), (1, 'control_state=invalid'))
        self.assertIsNone(before)


class ValidationTests(Base):
    def base_document(self):
        return run_document(['command-1'], [OWNER], granted_at=NOW - 60)

    def refused_document(self, document, label):
        write_control(self.control, document)
        with self.subTest(label=label):
            self.refused('control_unavailable')

    def test_every_malformed_document_is_refused(self):
        def mutate(change):
            document = copy.deepcopy(self.base_document())
            change(document)
            return document
        grant = lambda document: document['authorization']
        cases = {
            'extra top key': lambda d: d.update(extra=1),
            'extra authorization key': lambda d: grant(d).update(extra=1),
            'missing protocol': lambda d: d.pop('protocol'),
            'missing authorization': lambda d: d.pop('authorization'),
            'protocol 2': lambda d: d.update(protocol=2),
            'protocol true': lambda d: d.update(protocol=True),
            'protocol float': lambda d: d.update(protocol=1.0),
            'mode RUN': lambda d: d.update(mode='RUN'),
            'consume false': lambda d: d.update(consume_real_tasks=False),
            'consume 1': lambda d: d.update(consume_real_tasks=1),
            'questions on': lambda d: d.update(send_questions=True),
            'lark on': lambda d: d.update(listen_lark=True),
            'hub elsewhere': lambda d: d.update(hub_url='http://127.0.0.1:3351'),
            'id with space': lambda d: grant(d).update(id='a b'),
            'id empty': lambda d: grant(d).update(id=''),
            'id too long': lambda d: grant(d).update(id='a' * 65),
            'granted_by number': lambda d: grant(d).update(granted_by=1),
            'granted_at without Z': lambda d: grant(d).update(granted_at='2027-01-15T08:00:00'),
            'granted_at with offset': lambda d: grant(d).update(granted_at='2027-01-15T08:00:00+00:00'),
            'granted_at nonsense': lambda d: grant(d).update(granted_at='2027-13-45T99:00:00Z'),
            'expires before granted': lambda d: grant(d).update(expires_at=grant(d)['granted_at']),
            'window over 24h': lambda d: grant(d).update(expires_at='2027-01-16T08:01:01Z', granted_at='2027-01-15T08:00:00Z'),
            'no sources': lambda d: grant(d).update(sources=[]),
            'six sources': lambda d: grant(d).update(sources=[{**grant(d)['sources'][0], 'actor_id': 'a%d' % i} for i in range(6)]),
            'duplicate sources': lambda d: grant(d).update(sources=grant(d)['sources'] * 2),
            'source extra key': lambda d: grant(d)['sources'][0].update(extra='x'),
            'source missing key': lambda d: grant(d)['sources'][0].pop('actor_id'),
            'source empty value': lambda d: grant(d)['sources'][0].update(actor_id=''),
            'source not object': lambda d: grant(d).update(sources=['tenant']),
            'no commands': lambda d: grant(d).update(command_ids=[]),
            'twenty-one commands': lambda d: grant(d).update(command_ids=['c%d' % i for i in range(21)]),
            'duplicate commands': lambda d: grant(d).update(command_ids=['command-1', 'command-1']),
            'command not a string': lambda d: grant(d).update(command_ids=[1]),
            'command empty': lambda d: grant(d).update(command_ids=['']),
            'command too long': lambda d: grant(d).update(command_ids=['c' * 257]),
            'commands not a list': lambda d: grant(d).update(command_ids='command-1'),
            'authorization not an object': lambda d: d.update(authorization=[]),
        }
        for label, change in cases.items():
            self.refused_document(mutate(change), label)
        for label, text in (('not json', '{broken'), ('empty object', '{}'), ('list', '[]'), ('null', 'null'),
                            ('deep', '[' * 2000 + ']' * 2000)):
            (self.control / 'control.json').write_text(text)
            (self.control / 'control.json').chmod(0o600)
            with self.subTest(label=label):
                self.refused('control_unavailable')

    def test_the_largest_allowed_document_is_accepted(self):
        sources = [Source('tenant', 'app', 'chat', 'a%d' % i) for i in range(5)]
        commands = ['command-%d' % i for i in range(1, 4)] + ['unused-%d' % i for i in range(17)]
        self.grant(commands=commands, sources=[OWNER] + sources[:4], ttl=24 * 3600)
        self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='worker').state, 'planning_claimed')

    def test_a_window_one_second_over_a_day_is_refused(self):
        self.grant(ttl=24 * 3600 + 1)
        self.refused('control_unavailable')

    def test_file_and_directory_permissions_are_enforced(self):
        self.grant()
        (self.control / 'control.json').chmod(0o644)
        self.refused('control_unavailable')
        (self.control / 'control.json').chmod(0o600)
        os.chmod(self.control, 0o755)
        self.refused('control_unavailable')
        os.chmod(self.control, 0o700)
        self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='worker').state, 'planning_claimed')

    def test_a_symlinked_control_file_is_refused(self):
        self.grant()
        real = self.root / 'elsewhere.json'
        (self.control / 'control.json').rename(real)
        (self.control / 'control.json').symlink_to(real)
        self.refused('control_unavailable')

    def test_an_oversized_control_file_is_refused(self):
        self.grant()
        (self.control / 'control.json').write_text(' ' * 5000 + json.dumps(run_document(['command-1'], [OWNER], granted_at=NOW - 60)))
        (self.control / 'control.json').chmod(0o600)
        self.refused('control_unavailable')


class WindowTests(Base):
    def test_the_window_is_start_inclusive_and_end_exclusive(self):
        self.grant(granted_at=NOW, ttl=600)
        self.clock.value = NOW - 1
        self.refused('authorization_expired')
        self.clock.value = NOW
        self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='worker').state, 'planning_claimed')
        self.clock.value = NOW + 599
        self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='worker').state, 'planning_claimed')
        self.clock.value = NOW + 600
        self.refused('authorization_expired', key='worker')   # even the same key: re-read needs a valid window too

    def test_an_expired_authorization_claims_nothing(self):
        self.grant(granted_at=NOW - 7200, ttl=3600)
        self.refused('authorization_expired')

    def test_a_start_in_the_future_claims_nothing(self):
        self.grant(granted_at=NOW + 60)
        self.refused('authorization_expired')


class RevocationTests(Base):
    def test_replacing_the_file_with_hold_stops_the_next_claim(self):
        self.grant(commands=('command-1', 'command-2'))
        self.intake.claim_for_planning('command-1', claim_id='a')
        write_control(self.control, HOLD)
        self.refused('hold', 'command-2')
        self.refused('hold', 'command-1', key='a')   # claimed work stays claimed; the re-read is refused

    def test_removing_the_file_stops_the_next_claim(self):
        self.grant()
        (self.control / 'control.json').unlink()
        self.refused('control_unavailable')

    def revoke_during_claim(self, change):
        """Run the claim, and let `change` happen after the row is written and before the final re-check."""
        original = PlanningIntake._recheck_authorization

        def recheck(module, authorization, command_id, *rest):   # rest: the source, re-checked since the strict-parsing change
            change()
            return original(module, authorization, command_id, *rest)
        return mock.patch.object(PlanningIntake, '_recheck_authorization', recheck)

    def test_a_revocation_during_the_claim_rolls_everything_back(self):
        self.grant()
        before = self.snapshot()
        with self.revoke_during_claim(lambda: write_control(self.control, HOLD)), self.assertRaises(PlanningClaimPaused) as caught:
            self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual(caught.exception.reason, 'revoked')
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(self.intake.db.in_transaction)
        self.assertEqual(self.intake.get('command-1').state, 'awaiting_planning')

    def test_a_replaced_authorization_during_the_claim_is_a_revocation(self):
        self.grant(commands=('command-1',), authorization_id='auth-1')
        before = self.snapshot()
        with self.revoke_during_claim(lambda: self.grant(commands=('command-1',), authorization_id='auth-2')), \
                self.assertRaises(PlanningClaimPaused) as caught:
            self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual((caught.exception.reason, self.snapshot()), ('revoked', before))

    def test_dropping_the_command_during_the_claim_is_a_revocation(self):
        self.grant(commands=('command-1',))
        before = self.snapshot()
        with self.revoke_during_claim(lambda: self.grant(commands=('command-2',))), self.assertRaises(PlanningClaimPaused):
            self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual(self.snapshot(), before)

    def test_expiry_during_the_claim_is_a_revocation(self):
        self.grant(granted_at=NOW - 60, ttl=120)
        before = self.snapshot()
        with self.revoke_during_claim(lambda: setattr(self.clock, 'value', NOW + 1000)), self.assertRaises(PlanningClaimPaused):
            self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual(self.snapshot(), before)

    def test_an_unreadable_file_during_the_claim_is_a_revocation(self):
        self.grant()
        before = self.snapshot()
        with self.revoke_during_claim(lambda: (self.control / 'control.json').unlink()), self.assertRaises(PlanningClaimPaused):
            self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual(self.snapshot(), before)

    def test_after_a_revoked_attempt_a_fresh_authorization_claims_normally(self):
        self.grant()
        with self.revoke_during_claim(lambda: write_control(self.control, HOLD)), self.assertRaises(PlanningClaimPaused):
            self.intake.claim_for_planning('command-1', claim_id='worker')
        self.grant(authorization_id='auth-2')
        request = self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual(request.state, 'planning_claimed')
        self.assertEqual(self.intake.db.execute('SELECT authorization_id FROM planning_claim_authorizations').fetchone()[0], 'auth-2')


class RefusalLeavesNoTraceTests(Base):
    def test_no_refusal_writes_a_row_an_audit_event_or_a_ledger_entry(self):
        before = self.snapshot()
        scenarios = [lambda: write_control(self.control, HOLD),
                     lambda: self.grant(granted_at=NOW - 9000, ttl=3600),
                     lambda: self.grant(commands=('other',)),
                     lambda: (self.control / 'control.json').write_text('{')]
        for index, prepare in enumerate(scenarios):
            prepare()
            with self.subTest(index=index), self.assertRaises(PlanningClaimPaused):
                self.intake.claim_for_planning('command-1', claim_id='worker')
            self.assertEqual(self.snapshot(), before)
            self.assertFalse(self.intake.db.in_transaction)


class ConcurrencyTests(Base):
    def run_claimers(self, jobs):
        """jobs: (command, key). Each in its own thread with its own connection. -> list of outcomes."""
        outcomes, barrier = [], threading.Barrier(len(jobs))

        def work(command, key):
            module = PlanningIntake(self.database, allowed_sources=[OWNER, OTHER], control_dir=self.control,
                                    run_protocol=True, clock=self.clock)
            try:
                barrier.wait(10)
                outcomes.append((command, key, module.claim_for_planning(command, claim_id=key).claim_id))
            except PlanningClaimPaused as error:
                outcomes.append((command, key, 'paused:' + error.reason))
            except PlanningError:
                outcomes.append((command, key, 'refused'))
            finally:
                module.close()
        threads = [threading.Thread(target=work, args=job) for job in jobs]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        self.assertEqual(len(outcomes), len(jobs))
        return outcomes

    def test_many_keys_racing_for_one_command_produce_exactly_one_claim(self):
        self.grant()
        outcomes = self.run_claimers([('command-1', 'key-%d' % index) for index in range(12)])
        winners = [key for _, key, result in outcomes if result == key]
        self.assertEqual(len(winners), 1)
        self.assertEqual({result for _, key, result in outcomes if key != winners[0]}, {'refused'})
        self.assertEqual(self.intake.get('command-1').claim_id, winners[0])
        self.assertEqual([event['event'] for event in self.intake.audit('command-1')], ['intent_accepted', 'planning_claimed'])
        self.assertEqual(self.intake.db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 1)

    def test_a_claim_race_never_goes_beyond_the_authorization(self):
        self.grant(commands=('command-1', 'command-2'))
        jobs = [(command, 'key-%s-%d' % (command, index)) for command in ('command-1', 'command-2', 'command-3') for index in range(4)]
        outcomes = self.run_claimers(jobs)
        claimed = {command for command, key, result in outcomes if result == key}
        self.assertEqual(claimed, {'command-1', 'command-2'})
        self.assertEqual({result for command, _, result in outcomes if command == 'command-3'}, {'paused:not_authorized'})
        self.assertEqual(self.intake.get('command-3').state, 'awaiting_planning')
        self.assertEqual(self.intake.db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 2)

    def test_claims_racing_a_revocation_are_each_whole_or_absent(self):
        self.grant(commands=('command-1', 'command-2', 'command-3'))
        gate = threading.Event()
        original = PlanningIntake._recheck_authorization

        def recheck(module, authorization, command_id, *rest):   # rest: the source, re-checked since the strict-parsing change
            if command_id == 'command-1':
                write_control(self.control, HOLD)   # revoked while command-1 is mid-claim
                gate.set()
            return original(module, authorization, command_id, *rest)
        with mock.patch.object(PlanningIntake, '_recheck_authorization', recheck):
            first = self.run_claimers([('command-1', 'a')])
        self.assertEqual(first[0][2], 'paused:revoked')
        later = self.run_claimers([('command-2', 'b'), ('command-3', 'c')])
        self.assertEqual({result for _, _, result in later}, {'paused:hold'})
        self.assertEqual([self.intake.get('command-%d' % n).state for n in (1, 2, 3)], ['awaiting_planning'] * 3)
        self.assertEqual(self.intake.db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 0)

    def test_separate_processes_racing_for_one_command_produce_one_claim(self):
        self.grant(granted_at=time.time() - 60)   # the children use the real clock
        program = ('import sys, time\nfrom super_agent.command_inbox import Source\n'
                   'from super_agent.first_module import PlanningIntake, PlanningError\n'
                   "owner=Source('tenant','app','chat','owner'); other=Source('tenant','app','chat','other')\n"
                   'm=PlanningIntake(sys.argv[1],allowed_sources=[owner,other],control_dir=sys.argv[2],run_protocol=True)\n'
                   'try:\n    print(m.claim_for_planning("command-1",claim_id=sys.argv[3]).claim_id)\n'
                   'except PlanningError:\n    print("refused")\n')
        processes = [subprocess.Popen([sys.executable, '-c', program, str(self.database), str(self.control), 'key-%d' % index],
                                      cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                      env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'}) for index in range(6)]
        outputs = [process.communicate(timeout=60) for process in processes]
        self.assertEqual([process.returncode for process in processes], [0] * 6, outputs)
        printed = [out.strip() for out, _ in outputs]
        self.assertEqual(len([line for line in printed if line.startswith('key-')]), 1)
        self.assertEqual(printed.count('refused'), 5)
        self.assertEqual(self.intake.db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 1)


class RestartTests(Base):
    def test_a_claim_survives_a_restart_and_is_not_requeued(self):
        self.grant()
        first = self.intake.claim_for_planning('command-1', claim_id='worker')
        self.intake.close()
        reopened = self.open()
        self.assertEqual(reopened.get('command-1'), first)
        self.assertEqual(reopened.claim_for_planning('command-1', claim_id='worker'), first)
        with self.assertRaises(PlanningError):
            reopened.claim_for_planning('command-1', claim_id='replacement')
        self.assertEqual(reopened.db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 1)

    def test_a_restart_without_the_authorization_cannot_reclaim(self):
        self.grant()
        self.intake.claim_for_planning('command-1', claim_id='worker')
        self.intake.close()
        write_control(self.control, HOLD)
        reopened = self.open()
        self.assertEqual(reopened.get('command-1').state, 'planning_claimed')
        self.refused('hold', module=reopened, key='worker')

    def test_a_process_killed_before_the_commit_leaves_no_trace(self):
        self.grant(granted_at=time.time() - 60)   # the child uses the real clock
        program = ('import os, sys\nfrom super_agent.command_inbox import Source\nfrom super_agent.first_module import PlanningIntake\n'
                   "owner=Source('tenant','app','chat','owner'); other=Source('tenant','app','chat','other')\n"
                   'm=PlanningIntake(sys.argv[1],allowed_sources=[owner,other],control_dir=sys.argv[2],run_protocol=True)\n'
                   'm.db.create_function("die",0,lambda: os._exit(73))\n'
                   'm.db.execute("CREATE TEMP TRIGGER die_before_ledger BEFORE INSERT ON planning_claim_authorizations BEGIN SELECT die(); END")\n'
                   'm.claim_for_planning("command-1",claim_id="crashed")\n')
        before = self.snapshot()
        done = subprocess.run([sys.executable, '-c', program, str(self.database), str(self.control)], cwd=ROOT,
                              capture_output=True, text=True, env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'}, timeout=60)
        self.assertEqual(done.returncode, 73, done.stderr)
        self.assertEqual(self.snapshot(), before)
        self.clock.value = time.time()
        self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='retry').claim_id, 'retry')


if __name__ == '__main__':
    unittest.main()
