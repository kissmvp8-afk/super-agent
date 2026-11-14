"""The pre-planning reuse switch (docs/preplanning-reuse-check.md): PlanningIntake(reuse_required=True).

Off (the default): today's behavior, the reuse checks apply only to a task that was explicitly enrolled. On: every planning claim
needs its enrolled requirement and a complete run of the three ordered checks (mature modules, resource metadata, GitHub); a claim
without them is refused before anything is written. The switch only adds a requirement; the HOLD/RUN control is still checked first.
"""
from dataclasses import asdict, replace
import hashlib
from pathlib import Path
import sqlite3
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from tests import test_preflight_entrypoints as entry_fixture
from tests.run_control import HOLD, write_control
from super_agent.action_preflight import ActionPreflight, PreflightError, ResourceLibrarySource
from super_agent.athena_active_runtime import ProductionActiveRuntime
from super_agent.athena_planning_assembly import AthenaPlanningAssembly
from super_agent.knowledge import AccessContext, Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_identity import DecisionEndpoint
from super_agent.preflight_bindings import ReuseCheckBinding
from super_agent.resource_catalog import ResourceCatalog
from super_agent.command_inbox import Intent
from super_agent.first_module import PlanningClaimPaused, PlanningError, PlanningIntake


class ReuseSwitchTests(unittest.TestCase):
    setUp = entry_fixture.EntryPreflightTests.setUp
    prepare = entry_fixture.EntryPreflightTests.prepare
    claim = entry_fixture.EntryPreflightTests.claim
    claims = entry_fixture.EntryPreflightTests.claims

    def switched(self, on=True):
        intake = PlanningIntake(self.path, allowed_sources=[self.owner], control_dir=self.control, run_protocol=True,
                                reuse_required=on)
        self.addCleanup(intake.close)
        return intake

    def state(self):
        return self.intake.get('cmd').state

    def test_off_by_default_an_unenrolled_task_claims_as_before(self):
        self.assertIs(self.intake.reuse_required, False)
        self.assertEqual(self.intake.claim_for_planning('cmd', claim_id='claim').state, 'planning_claimed')

    def test_on_an_unenrolled_task_is_refused_before_anything_is_written(self):
        intake = self.switched()
        before = intake.db.execute('SELECT count(*) FROM planning_intake_audit').fetchone()[0]
        with self.assertRaisesRegex(PlanningError, 'reuse checks are required'):
            intake.claim_for_planning('cmd', claim_id='claim')
        self.assertEqual((self.state(), self.claims()), ('awaiting_planning', 0))
        self.assertEqual(intake.db.execute('SELECT count(*) FROM planning_intake_audit').fetchone()[0], before)

    def test_on_an_enrolled_task_without_its_run_is_refused(self):
        intake = self.switched()
        intake.check_reuse('cmd', claim_id='claim', binding=self.binding)
        for kwargs in ({}, {'reuse_binding': self.binding}):
            with self.subTest(kwargs=list(kwargs)), self.assertRaises(PlanningError):
                intake.claim_for_planning('cmd', claim_id='claim', **kwargs)
        self.assertEqual(self.state(), 'awaiting_planning')

    def test_on_a_failed_github_search_cannot_be_claimed_and_a_fresh_complete_run_can(self):
        intake = self.switched()
        self.github.error = TimeoutError('fixture')
        run = intake.check_reuse('cmd', claim_id='claim', binding=self.binding)
        self.assertFalse(run['checks_complete'])
        with self.assertRaises(PreflightError):
            intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.binding, preflight_run_id=run['id'])
        self.assertEqual((self.state(), self.claims()), ('awaiting_planning', 0))
        self.github.error = None
        run = intake.check_reuse('cmd', claim_id='claim', binding=self.binding)
        self.assertEqual([check['source'] for check in run['checks']], ['modules', 'resources', 'github'])
        claimed = intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.binding, preflight_run_id=run['id'])
        self.assertEqual((claimed.state, self.claims()), ('planning_claimed', 1))

    def test_on_the_control_is_still_checked_first(self):
        intake = self.switched()
        write_control(self.control, HOLD)
        with self.assertRaises(PlanningClaimPaused):
            intake.claim_for_planning('cmd', claim_id='claim')   # HOLD, not the reuse requirement, is the reason
        with self.assertRaises(PlanningClaimPaused):
            intake.check_reuse('cmd', claim_id='claim', binding=self.binding)   # and the check itself does not run under HOLD
        self.assertEqual(self.github.calls, [])

    def test_an_already_claimed_task_is_read_back_without_new_checks(self):
        self.assertEqual(self.intake.claim_for_planning('cmd', claim_id='claim').state, 'planning_claimed')
        intake = self.switched()   # the switch is turned on after this task started
        self.assertEqual(intake.claim_for_planning('cmd', claim_id='claim').state, 'planning_claimed')
        self.assertEqual(self.github.calls, [])

    def test_the_switch_is_a_boolean(self):
        for value in (1, 'yes', None):
            with self.subTest(value=value), self.assertRaises(PlanningError):
                PlanningIntake(self.path, allowed_sources=[self.owner], reuse_required=value)


LIBRARY_SOURCES = ['modules', 'resources', 'resource_library', 'github']


class ResourceLibraryTests(unittest.TestCase):
    """The open-source resource library (ResourceCatalog) as the fourth ordered source: selected items only, read-only."""
    setUp_entry = entry_fixture.EntryPreflightTests.setUp
    claims = entry_fixture.EntryPreflightTests.claims

    def setUp(self):
        self.setUp_entry()
        self.library_path = Path(self.temp.name) / 'catalog.sqlite'
        catalog = ResourceCatalog(self.library_path, decision_verifier=lambda *args: True)
        try:
            self.selected = self.add(catalog, 'owner/sqlite-utils', 'selected')
            self.add(catalog, 'owner/sqlite-pending', None)
            self.add(catalog, 'owner/sqlite-rejected', 'rejected')
            other = AccessContext('other-tenant', 'owner', {self.scope})
            catalog.propose(other, self.scope, repository='owner/sqlite-other', revision='c' * 40, summary='SQLite helper',
                            category='storage', license_id='MIT')
        finally:
            catalog.close()
        self.library = ResourceLibrarySource(self.library_path)
        self.addCleanup(self.library.close)
        self.library_gate = ActionPreflight(self.path, github_search=self.github, clock=self.clock, resource_library=self.library)
        self.addCleanup(self.library_gate.close)
        self.library_binding = ReuseCheckBinding(self.library_gate, self.ctx, self.scope, 'sqlite')

    def add(self, catalog, repository, decision):
        revision = hashlib.sha1(repository.encode()).hexdigest()
        candidate = catalog.propose(self.ctx, self.scope, repository=repository, revision=revision,
                                    summary='SQLite storage helper', category='storage', license_id='MIT')
        if decision:
            catalog.decide(self.ctx, self.scope, candidate['id'], decision=decision, event_id='event-' + repository,
                           evidence={})
        return candidate['id']

    def digest(self):
        return hashlib.sha256(self.library_path.read_bytes()).hexdigest()

    def test_the_library_is_searched_in_order_selected_items_only_and_the_run_is_claimable(self):
        run = self.intake.check_reuse('cmd', claim_id='claim', binding=self.library_binding)
        self.assertEqual([check['source'] for check in run['checks']], LIBRARY_SOURCES)
        evidence = run['checks'][2]['evidence_json']
        found = [match['id'] for scope in evidence['scopes'] for match in scope['matches']]
        self.assertEqual(found, [self.selected])   # not pending, not rejected, not another tenant's
        self.assertEqual(run['checks'][2]['status'], 'matched')
        claimed = self.intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.library_binding,
                                                 preflight_run_id=run['id'])
        self.assertEqual((claimed.state, self.claims()), ('planning_claimed', 1))

    def test_a_library_decision_after_the_run_makes_the_claim_stale(self):
        run = self.intake.check_reuse('cmd', claim_id='claim', binding=self.library_binding)
        catalog = ResourceCatalog(self.library_path, decision_verifier=lambda *args: True)
        try:
            self.add(catalog, 'owner/sqlite-new', 'selected')
        finally:
            catalog.close()
        with self.assertRaisesRegex(PreflightError, 'catalog changed'):
            self.intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.library_binding,
                                           preflight_run_id=run['id'])
        self.assertEqual((self.intake.get('cmd').state, self.claims()), ('awaiting_planning', 0))

    def test_a_library_failure_stops_the_run_before_github(self):
        self.library._db.close()   # e.g. the file became unreadable
        run = self.intake.check_reuse('cmd', claim_id='claim', binding=self.library_binding)
        self.assertEqual([(c['source'], c['status']) for c in run['checks']],
                         [('modules', 'no_match'), ('resources', 'no_match'), ('resource_library', 'error')])
        self.assertEqual(self.github.calls, [])
        with self.assertRaises(PreflightError):
            self.intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.library_binding,
                                           preflight_run_id=run['id'])

    def test_a_run_without_the_library_cannot_be_claimed_by_a_gate_with_it(self):
        from super_agent.action_preflight import ActionRequest
        request = ActionRequest('action', 'task', 'planning', 'a' * 64)
        run = self.gate.check(self.ctx, self.scope, request, query='sqlite')
        self.assertTrue(run['checks_complete'])
        self.assertFalse(self.library_gate.get(self.ctx, self.scope, run['id'])['checks_complete'])
        with self.assertRaises(PreflightError):
            self.library_gate.claim(self.ctx, self.scope, run['id'], request, mode='simulation')
        self.assertNotEqual(self.binding.identity(), self.library_binding.identity())   # an enrollment names its sources
        self.assertEqual(self.library_binding.identity()['resource_library'], {'path': str(self.library_path.resolve())})
        self.assertNotIn('resource_library', self.binding.identity())   # identities recorded before are unchanged

    def test_a_run_with_its_sources_in_another_order_is_refused(self):
        from super_agent.action_preflight import ActionRequest
        request = ActionRequest('action', 'task', 'planning', 'a' * 64)
        good = self.library_gate.check(self.ctx, self.scope, request, query='sqlite')
        db = self.library_gate.db
        row = db.execute('SELECT * FROM action_preflights WHERE id=?', (good['id'],)).fetchone()
        with db:   # the same evidence, recorded with library and resources swapped (rows are append-only, so a new run)
            db.execute('INSERT INTO action_preflights VALUES (?,?,?,?,?,?,?,?,?,?,?)', ('swapped',) + tuple(row)[1:])
            for check in db.execute('SELECT * FROM action_preflight_checks WHERE run_id=?', (good['id'],)).fetchall():
                source = {'resources': 'resource_library', 'resource_library': 'resources'}.get(check['source'], check['source'])
                db.execute('INSERT INTO action_preflight_checks VALUES (?,?,?,?,?,?)',
                           ('swapped', check['position'], source, check['status'], check['evidence_json'], check['recorded_at']))
        self.assertTrue(self.library_gate.get(self.ctx, self.scope, 'swapped')['checks_complete'])
        with self.assertRaisesRegex(PreflightError, 'ordered'):
            self.library_gate.claim(self.ctx, self.scope, 'swapped', request, mode='simulation')

    def test_the_library_is_never_written(self):
        before = self.digest()
        run = self.intake.check_reuse('cmd', claim_id='claim', binding=self.library_binding)
        self.intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.library_binding, preflight_run_id=run['id'])
        self.assertEqual(self.digest(), before)
        with self.assertRaises(sqlite3.OperationalError):
            self.library._db.execute("UPDATE resource_candidates SET state='selected'")

    def test_a_library_must_exist_and_be_one_and_the_query_must_fit(self):
        with self.assertRaises(PreflightError):
            ResourceLibrarySource(Path(self.temp.name) / 'missing.sqlite')
        with self.assertRaises(PreflightError):
            ResourceLibrarySource(self.path)   # the planning database is not a resource library
        with self.assertRaises(PreflightError):
            ActionPreflight(self.path, github_search=self.github, resource_library=str(self.library_path))
        with self.assertRaises(PreflightError):
            ReuseCheckBinding(self.library_gate, self.ctx, self.scope, 'q' * 201)


class ProductionPassThroughTests(unittest.TestCase):
    """The switch reaches the intake from the production entry: ProductionActiveRuntime -> AthenaPlanningAssembly -> workbench."""

    def setUp(self):
        import tempfile
        from tests.test_planning_hub_worker import FakeProtocolClient
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.owner_source = entry_fixture.Source('tenant', 'command-app', 'command-chat', 'ou_command_owner')
        self.endpoint = DecisionEndpoint('hub', 'athena', 'tenant', 'decision-app')
        self.worker = FakeProtocolClient

    def assembly(self, **switches):
        channel = SimpleNamespace(delivered=lambda *args: True, answer_verified_choice=lambda evidence: True)
        assembly = AthenaPlanningAssembly(
            self.root / 'work.db', owner=self.owner_source, endpoint=self.endpoint, operator='ou_decision_owner', chat='oc_owner',
            command_bot='ou_bot', confirmation_reference='synthetic', authority='test-authority', command_verifier=object(),
            requirements=[DecisionRequirement('os', Scope('project', 'synthetic'), 'q', ('a', 'b'))], askable_keys=['os'],
            decision_options={'os': {0, 1}}, worker_client=self.worker(), channel_client=channel, send_sdk=lambda body: None,
            rule_name='planner', source_name='lab', initial_event_types=['planning.start'], enabled=True, **switches)
        self.addCleanup(assembly.close)
        return assembly

    def test_the_assembly_passes_the_switch_to_the_intake(self):
        self.assertIs(self.assembly().workbench.intake.reuse_required, False)
        self.assertIs(self.assembly(reuse_required=True).workbench.intake.reuse_required, True)

    def runtime(self, binding, **switches):
        pairing = dict(kind='user_confirmed_installation', platform_cross_app_user_id_verified=False,
                       owner=asdict(self.owner_source), endpoint=asdict(self.endpoint), operator='ou_decision_owner',
                       chat='oc_owner', command_bot_open_id='ou_bot', confirmation_reference='fixture', authority='test-authority')
        roles = {'channel': {'name': 'athena'}, 'worker': {'name': 'planning'}, 'source': {'name': 'lab'}}
        policy = {'question_key': 'os', 'scope': {'kind': 'project', 'identifier': 'synthetic'}, 'question': 'q',
                  'options': ['a', 'b'], 'command_id': 'cmd'}
        built = []
        with patch('super_agent.athena_active_runtime.HubBindings',
                   return_value=SimpleNamespace(worker=object(), channel=object(), emit=lambda event: True)), \
             patch('super_agent.athena_active_runtime.BoundLarkSender', return_value=object()), \
             patch('super_agent.athena_active_runtime.AthenaPlanningAssembly',
                   side_effect=lambda *a, **k: built.append(k) or SimpleNamespace(close=lambda: None,
                                                                                  workbench=SimpleNamespace(intake=object()))), \
             patch('super_agent.athena_active_runtime.HermesPlanningHandoff', return_value=object()), \
             patch('super_agent.athena_active_runtime.ScopedActiveTask', return_value=object()):
            ProductionActiveRuntime(self.root / 'athena.db', pairing=pairing, policy=policy, roles=roles, api=object(),
                                    inbox_path='unused', intake_path='unused', rule_name='planner', hub_url='http://127.0.0.1:1',
                                    connection_ready=lambda: False, enabled=True, reuse_binding=binding, **switches)
        return built

    def observed_binding(self, library):
        from tests.test_action_preflight import FixtureGitHub
        github = FixtureGitHub(lambda: 1000)
        github.simulated = False
        scope = Scope('project', 'synthetic')
        gate = ActionPreflight(self.root / 'athena.db', github_search=github, mode='observed', clock=lambda: 1000,
                               resource_library=library)
        self.addCleanup(gate.close)
        return ReuseCheckBinding(gate, AccessContext('tenant', 'ou_command_owner', {scope}), scope, 'sqlite')

    def test_production_passes_the_switch_and_requires_the_library_when_on(self):
        library_path = self.root / 'catalog.sqlite'
        ResourceCatalog(library_path).close()
        library = ResourceLibrarySource(library_path)
        self.addCleanup(library.close)
        with_library, without_library = self.observed_binding(library), self.observed_binding(None)
        self.assertIs(self.runtime(without_library)[0]['reuse_required'], False)   # off: as before
        self.assertIs(self.runtime(with_library, reuse_required=True)[0]['reuse_required'], True)
        for binding in (None, without_library):
            with self.subTest(binding=binding), self.assertRaises(PlanningError):
                self.runtime(binding, reuse_required=True)
        with self.assertRaises(PlanningError):
            self.runtime(with_library, reuse_required='yes')


if __name__ == '__main__':
    unittest.main()
