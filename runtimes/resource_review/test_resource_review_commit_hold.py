"""Current control permission is separate from historical answer evidence."""
import json
import os
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from unittest import mock

from super_agent.planning_hold import HOLD_DOCUMENT, PlanningHoldDenied
import resource_review_commit as commit
import resource_review_supervisor as supervisor
from test_resource_review_recovery import Fixture, OPERATOR


class CommitHoldTests(Fixture):
    def prepared(self):
        candidate = self.propose('owner/hold-test')
        self.attempt(candidate, phase='completed', choice=0)
        return candidate, self.commit_runtime(candidate)

    def write_control(self, runtime, document):
        path = runtime.control_dir / 'control.json'
        path.write_text(json.dumps(document), encoding='utf-8')
        path.chmod(0o600)

    def recover_with(self, candidate, runtime):
        return commit.recover_commit(
            self.root / candidate, self.catalog_path, owner=self.owner,
            endpoint=self.endpoint, operator=OPERATOR, context=self.context,
            scope=self.scope, candidate_id=candidate, runtime=runtime)

    def snapshot(self):
        return {
            'catalog': self.catalog_path.read_bytes(),
            'reviews': {
                str(path.relative_to(self.root)): path.read_bytes()
                for path in self.root.rglob('*') if path.is_file()
            },
        }

    def pairing_reader(self, *args):
        return json.dumps({
            'kind': 'user_confirmed_installation',
            'platform_cross_app_user_id_verified': False,
            'owner': asdict(self.owner),
        })

    def test_hold_recover_changes_neither_catalog_nor_markers(self):
        candidate, runtime = self.prepared()
        self.write_control(runtime, HOLD_DOCUMENT)
        before = self.snapshot()
        with mock.patch('super_agent.resource_catalog.ResourceCatalog') as factory:
            with self.assertRaises(PlanningHoldDenied) as caught:
                self.recover_with(candidate, runtime)
            factory.assert_not_called()
        self.assertEqual(caught.exception.reason, 'hold')
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.decisions(candidate), [])

    def test_valid_claim_authorization_commits_and_is_idempotent(self):
        candidate, runtime = self.prepared()
        result = self.recover_with(candidate, runtime)
        self.assertEqual(result['state'], 'selected')
        self.assertEqual(self.status(candidate), 'done')
        before = self.snapshot()
        self.assertEqual(self.recover_with(candidate, runtime), result)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(
            self.decisions(candidate), [('event-' + candidate[:12], 'selected')])

    def test_revocation_after_first_check_before_catalog_open_refuses(self):
        candidate, runtime = self.prepared()
        before = self.snapshot()
        original = commit.recorded_answer

        def revoke_after_read(database):
            answer = original(database)
            self.write_control(runtime, HOLD_DOCUMENT)
            return answer

        with mock.patch.object(commit, 'recorded_answer', side_effect=revoke_after_read):
            with mock.patch('super_agent.resource_catalog.ResourceCatalog') as factory:
                with self.assertRaises(PlanningHoldDenied) as caught:
                    self.recover_with(candidate, runtime)
                factory.assert_not_called()
        self.assertEqual(caught.exception.reason, 'hold')
        self.assertEqual(self.snapshot(), before)

    def test_missing_expired_and_removed_command_refuse_without_writes(self):
        candidate, runtime = self.prepared()
        path = runtime.control_dir / 'control.json'
        valid = json.loads(path.read_text())
        for case, reason in (
                ('missing', 'control_unavailable'),
                ('expired', 'authorization_expired'),
                ('removed-command', 'not_authorized'),
                ('removed-source', 'not_authorized')):
            with self.subTest(case=case):
                document = json.loads(json.dumps(valid))
                if case == 'expired':
                    now = datetime.now(timezone.utc)
                    for key, hours in (('granted_at', 2), ('expires_at', 1)):
                        document['authorization'][key] = (
                            now - timedelta(hours=hours)).strftime('%Y-%m-%dT%H:%M:%SZ')
                elif case == 'removed-command':
                    document['authorization']['command_ids'] = ['another-command']
                elif case == 'removed-source':
                    document['authorization']['sources'][0]['actor_id'] = 'other'
                self.write_control(runtime, document)
                if case == 'missing':
                    path.unlink()
                before = self.snapshot()
                with self.assertRaises(PlanningHoldDenied) as caught:
                    self.recover_with(candidate, runtime)
                self.assertEqual(caught.exception.reason, reason)
                self.assertEqual(self.snapshot(), before)

    def test_hold_does_not_reserve_recovery_budget(self):
        candidate, runtime = self.prepared()
        self.write_control(runtime, HOLD_DOCUMENT)
        runtime.read_protected = self.pairing_reader
        before = self.snapshot()
        with self.assertRaises(PlanningHoldDenied) as caught:
            supervisor.reserve_retry(runtime, candidate, 'commit')
        self.assertEqual(caught.exception.reason, 'hold')
        self.assertEqual(self.snapshot(), before)

    def test_supervisor_stays_alive_and_starts_no_child_under_hold(self):
        candidate, runtime = self.prepared()
        self.write_control(runtime, HOLD_DOCUMENT)
        runtime.rehearsal = True
        runtime.hub_db = self.root.parent / 'unused-hub.db'
        runtime.catalog = self.catalog_path
        runtime.read_protected = self.pairing_reader
        runtime.validate_layout = lambda: None
        runtime.path = lambda *args, **kwargs: self.root
        lock = os.open(self.root.parent / 'supervisor-test.lock',
                       os.O_RDWR | os.O_CREAT, 0o600)
        self.addCleanup(os.close, lock)
        runtime.open_lock = lambda *args: lock
        before = self.snapshot()
        with mock.patch.object(supervisor.rt, 'from_arguments', return_value=runtime):
            with mock.patch.object(supervisor, 'ReadCatalog'):
                with mock.patch.object(supervisor, 'next_action',
                                       return_value=('commit', candidate)):
                    with mock.patch.object(supervisor.subprocess, 'run') as child:
                        supervisor.main(['--enabled', '--cycles', '2', '--interval', '0'])
                        child.assert_not_called()
        self.assertEqual(self.snapshot(), before)
