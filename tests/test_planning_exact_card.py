"""Synthetic boundaries only: no hub, SDK, service, credentials or network."""
from copy import deepcopy
import json
import unittest
from super_agent.first_module import PlanningError
from super_agent.planning_exact_card import ExactTaskCardReader
from tests import test_athena_active_task as active_fixture


class ExactCardTests(unittest.TestCase):
    setUpBase = active_fixture.ActiveTaskTests.setUpBase
    tearDown = active_fixture.ActiveTaskTests.tearDown
    def setUp(self):
        active_fixture.ActiveTaskTests.setUp(self)
        self.controller.prepare(); self.controller.publish_question()
        self.ask = self.worker.receipts[0][1]['ask'][0]
        self.card = dict(self.ask, id=20, version=1, kind='ask', state='open', rule='planner',
                         ref=None, choice=None, answer=None, by=None)
        del self.card['key']
        self.raw = dict(self.card, run_id=1, lane=self.a.workbench.intake.get(self.original.command_id).task_id,
                        source='lab', options=json.dumps(self.ask['options']))
        del self.raw['ref']  # Upstream stores message refs in deliveries, not cards.
        self.cards = [dict(self.card, id=2, state='done', version=3),
                      dict(self.card, id=3, kind='notice', state='closed'),
                      dict(self.card, id=4, title='unrelated'), self.card]
        self.deliveries = []; self.reads = []
        def state():
            self.reads.append('state'); return {'cards': deepcopy(self.cards)}
        def proof(card):
            self.reads.append(('proof', card))
            return {'card': deepcopy(self.raw), 'deliveries': deepcopy(self.deliveries)}
        self.reader = ExactTaskCardReader(read_state=state, read_card_proof=proof, enabled=True)
        self.controller.next_card = self.select
        self.controller.allow_send = True
        from tests.run_control import allow_card_send   # sending is authorized per card (RUN v2): the question exists now
        allow_card_send(self.a, self.control, self.original.command_id, 'os', [self.original.source])
    def select(self):
        return self.reader.select(self.a, command_id=self.original.command_id, question_key='os', rule_name='planner')
    def rejected(self):
        with self.assertRaises(PlanningError): self.controller.send_one()
        self.assertFalse(self.sent); self.assertFalse(self.acks)
        self.assertEqual(self.controller.db.execute('SELECT count(*) FROM planning_card_send_attempts').fetchone()[0], 0)
        with self.assertRaises(PlanningError): self.controller.send_one()
    def runtime(self, reader, *, allow_send=True):
        from dataclasses import asdict
        from types import SimpleNamespace
        from unittest.mock import patch
        from super_agent.athena_active_runtime import ProductionActiveRuntime
        pairing = dict(kind='user_confirmed_installation', platform_cross_app_user_id_verified=False,
                       owner=asdict(self.owner), endpoint=asdict(self.endpoint), operator='ou_decision_owner',
                       chat='oc_owner', command_bot_open_id='ou_bot', confirmation_reference='fixture', authority='test-authority')
        roles = {'channel': {'name': 'athena'}, 'worker': {'name': 'planning'}, 'source': {'name': 'lab'}}
        def forbidden(): raise AssertionError('global next must never run')
        transports = SimpleNamespace(worker=object(), channel=object(), emit=self.controller.emit, next_card=forbidden)
        with patch('super_agent.athena_active_runtime.HubBindings', return_value=transports), \
             patch('super_agent.athena_active_runtime.BoundLarkSender', return_value=object()), \
             patch('super_agent.athena_active_runtime.AthenaPlanningAssembly', return_value=self.a), \
             patch('super_agent.athena_active_runtime.HermesPlanningHandoff', return_value=self.h):
            return ProductionActiveRuntime(self.path, pairing=pairing, policy=self.policy, roles=roles,
                api=object(), inbox_path='unused', intake_path='unused', rule_name='planner',
                hub_url='http://127.0.0.1:1', connection_ready=lambda:False, enabled=True,
                allow_send=allow_send, exact_card_reader=reader)
    def test_production_wiring_never_calls_global_next(self):
        runtime = self.runtime(self.reader)
        self.assertFalse(self.reads)
        self.assertEqual(runtime.active.send_one()['card'], 20)
        self.assertEqual(len(self.sent), 1)
    def test_production_missing_reader_fails_closed(self):
        before = '\n'.join(self.controller.db.iterdump())
        with self.assertRaises(PlanningError): self.runtime(None)
        self.assertEqual(before, '\n'.join(self.controller.db.iterdump()))
        self.assertFalse(self.sent); self.assertFalse(self.reads)
    def test_production_disabled_reader_rejected_before_activation(self):
        self.reader.enabled = False
        before = '\n'.join(self.controller.db.iterdump())
        with self.assertRaises(PlanningError): self.runtime(self.reader)
        self.assertEqual(before, '\n'.join(self.controller.db.iterdump()))
        self.assertFalse(self.reads)
    def test_production_invalid_reader_rejected(self):
        with self.assertRaises(PlanningError): self.runtime(object())
        self.assertFalse(self.sent); self.assertFalse(self.reads)
    def test_history_notice_unrelated_ignored_without_mutation(self):
        before = '\n'.join(self.controller.db.iterdump()); cards = deepcopy(self.cards)
        self.assertEqual(self.select()['id'], 20)
        self.assertEqual(before, '\n'.join(self.controller.db.iterdump()))
        self.assertEqual(cards, self.cards); self.assertEqual(self.reads, ['state', ('proof', 20)])
        self.assertFalse(self.a.sender.delivery.pending)
    def test_send_durable_before_sdk_and_no_replay(self):
        send = self.a.sender.send
        def checked(body):
            row = self.controller.db.execute('SELECT * FROM planning_card_send_attempts').fetchone()
            self.assertEqual(row['state'], 'attempted'); self.assertEqual(row['card'], 20)
            return send(body)
        self.a.sender.send = checked
        self.assertEqual(self.controller.send_one()['card'], 20)
        self.assertEqual(self.acks, [(20, 1, 'om_planning')])
        with self.assertRaises(PlanningError): self.controller.send_one()
        with self.assertRaises(PlanningError): self.select()
        self.assertEqual(len(self.sent), 1)
    def test_duplicate_matches(self):
        self.cards.append(dict(self.card, id=21)); self.rejected()
    def test_excluded(self):
        self.a.sender.delivery.excluded_cards = frozenset({20}); self.rejected()
    def test_absent_proof(self):
        self.reader.read_card_proof = lambda _: None; self.rejected()
    def test_disabled(self):
        self.reader.enabled = False; self.rejected(); self.assertFalse(self.reads)
    def test_delivery_record_even_without_ref(self):
        self.deliveries = [{'tries': 1, 'ref': None}]; self.rejected()
    def test_delivery_ack_with_null_view_ref(self):
        self.deliveries = [{'version': 1, 'ref': 'old-message'}]; self.rejected()
    def test_existing_unknown_attempt(self):
        with self.controller.db:
            self.controller.db.execute("INSERT INTO planning_card_send_attempts VALUES (?,?,20,'attempted',NULL)", (self.original.command_id, 'os'))
        with self.assertRaises(PlanningError): self.select()
        self.assertFalse(self.reads); self.assertFalse(self.sent)
    def test_raw_provenance_matrix(self):
        for field, value in [('run_id', 2), ('run_id', True), ('lane', 'foreign'), ('source', 'foreign'),
                             ('rule', 'other'), ('version', 2), ('id', 21), ('kind', 'notice'),
                             ('state', 'done'), ('options', '["wrong"]'), ('title', 'wrong'),
                             ('text', 'wrong'), ('about', 'wrong'), ('choice', 0)]:
            with self.subTest(field=field, value=value):
                old = self.raw[field]; self.raw[field] = value
                with self.assertRaises(PlanningError): self.select()
                self.raw[field] = old
        self.assertFalse(self.sent)
    def test_canonical_matrix(self):
        for field, value in [('version', 2), ('version', True), ('id', True), ('state', 'done'),
                             ('rule', 'other'), ('ref', 'message'), ('choice', 0),
                             ('answer', 'answered'), ('by', 'someone'), ('options', ['wrong'])]:
            with self.subTest(field=field):
                old = self.card[field]; self.card[field] = value
                with self.assertRaises(PlanningError): self.select()
                self.card[field] = old
        self.assertFalse(self.sent)
    def test_read_failure_zero_send_quarantined_no_reset(self):
        self.reader.read_state = lambda: (_ for _ in ()).throw(OSError('unavailable'))
        self.rejected()
        with self.assertRaises(PlanningError): self.controller.recover_confirmed_local_phase()
        self.assertEqual(self.controller.db.execute('SELECT phase FROM athena_active_task').fetchone()[0], 'card_claim_attempted')
    def test_local_run_not_acknowledged(self):
        with self.controller.db: self.controller.db.execute("UPDATE planning_hub_runs SET state='attempted'")
        self.rejected(); self.assertFalse(self.reads)

    def test_constructor_requires_explicit_read_dependencies(self):
        for kwargs in ({'read_state': None, 'read_card_proof': lambda _: {}},
                       {'read_state': lambda: {}, 'read_card_proof': None},
                       {'read_state': lambda: {}, 'read_card_proof': lambda _: {}, 'enabled': 1}):
            with self.subTest(kwargs=kwargs), self.assertRaises(PlanningError):
                ExactTaskCardReader(**kwargs)

    def test_send_disabled_runtime_does_not_read_or_fall_back(self):
        runtime = self.runtime(None, allow_send=False)
        with self.assertRaises(PlanningError): runtime.active.send_one()
        self.assertFalse(self.reads); self.assertFalse(self.sent)
        # Turning on the gate later still must not restore global /next.
        runtime.active.allow_send = True
        with self.assertRaises(PlanningError): runtime.active.send_one()
        self.assertFalse(self.reads); self.assertFalse(self.sent)

    def test_selected_result_is_detached_from_read_evidence(self):
        self.reader.read_state = lambda: {'cards': self.cards}
        selected = self.select()
        selected['options'].append('mutated')
        self.assertEqual(self.card['options'], self.ask['options'])

    def test_incomplete_canonical_delivery_fields_rejected(self):
        for field in ('ref', 'choice', 'answer', 'by'):
            with self.subTest(field=field):
                value = self.card.pop(field)
                with self.assertRaises(PlanningError): self.select()
                self.card[field] = value

    def test_incomplete_raw_delivery_fields_rejected(self):
        for field in ('choice', 'answer', 'by'):
            with self.subTest(field=field):
                value = self.raw.pop(field)
                with self.assertRaises(PlanningError): self.select()
                self.raw[field] = value

    def test_canonical_about_is_optional_but_never_unverified(self):
        del self.card['about']
        self.assertEqual(self.select()['about'], self.ask['about'])
        self.assertNotIn('about', self.card)
        self.raw['about'] = 'another-task'
        with self.assertRaises(PlanningError): self.select()

    def test_disagreeing_canonical_about_is_rejected(self):
        self.card['about'] = 'another-task'
        with self.assertRaises(PlanningError): self.select()

    def test_actual_pinned_upstream_card_and_delivery_shapes(self):
        from pathlib import Path
        import shutil
        import subprocess
        if not shutil.which('node'):
            self.skipTest('Node 24+ required for pinned TypeScript and SQLite fixture')
        version = subprocess.run(['node', '--version'], capture_output=True, text=True, check=True).stdout
        if int(version.strip().removeprefix('v').split('.')[0]) < 24:
            self.skipTest('Node 24+ required for pinned TypeScript and SQLite fixture')
        root = Path(__file__).resolve().parents[1]
        payload = {'ask': self.ask, 'task': self.raw['lane']}
        result = subprocess.run(['node', str(root / 'tests/upstream_exact_card_fixture.mjs')],
                                input=json.dumps(payload), capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        proof = json.loads(result.stdout)
        fresh, attempted = proof['fresh'], proof['attempted']
        self.assertNotIn('about', fresh['canonical'])
        self.assertNotIn('ref', fresh['raw'])
        self.assertEqual(fresh['deliveries'], [])
        self.cards = [fresh['canonical']]
        self.raw, self.deliveries = fresh['raw'], fresh['deliveries']
        selected = self.select()
        self.assertEqual(selected['about'], self.ask['about'])
        self.assertEqual(selected['id'], fresh['raw']['id'])
        self.assertEqual(attempted['canonical']['ref'], None)
        self.assertEqual(attempted['deliveries'][0]['tries'], 1)
        self.deliveries = attempted['deliveries']
        with self.assertRaises(PlanningError): self.select()
        self.deliveries = []
        self.assertEqual(self.controller.send_one()['card'], fresh['raw']['id'])
        self.assertEqual(len(self.sent), 1)

    def test_invalid_state_or_partial_proof_fails_closed(self):
        state_reader, proof_reader = self.reader.read_state, self.reader.read_card_proof
        for state in (None, {}, {'cards': None}, {'cards': tuple(self.cards)}, {'cards': []}):
            with self.subTest(state=state):
                self.reader.read_state = lambda: state
                with self.assertRaises(PlanningError): self.select()
        self.reader.read_state = state_reader
        for proof in (None, {}, {'card': self.raw}, {'deliveries': []},
                      {'card': None, 'deliveries': []}, {'card': self.raw, 'deliveries': None},
                      {'card': self.raw, 'deliveries': [], 'partial': True}):
            with self.subTest(proof=proof):
                self.reader.read_card_proof = lambda _: proof
                with self.assertRaises(PlanningError): self.select()
        self.reader.read_card_proof = proof_reader
        self.assertFalse(self.sent)

    def test_any_delivery_record_requires_reconciliation(self):
        for delivery in ({}, {'tries': 0}, {'channel': 'other', 'tries': 0},
                         {'version': 0, 'ref': None}):
            with self.subTest(delivery=delivery):
                self.deliveries = [delivery]
                with self.assertRaises(PlanningError): self.select()
        self.assertFalse(self.sent)

    def test_proof_failure_is_sanitized_and_not_retried(self):
        self.reader.read_card_proof = lambda _: (_ for _ in ()).throw(OSError('private diagnostic'))
        with self.assertRaisesRegex(PlanningError, '^complete exact card evidence unavailable; no send$'):
            self.controller.send_one()
        self.assertFalse(self.sent)
        with self.assertRaises(PlanningError): self.controller.send_one()
        self.assertEqual(self.reads, ['state'])

    def test_card_ids_outside_safe_integer_range_rejected(self):
        for value in (0, -1, 9007199254740992, '20'):
            with self.subTest(value=value):
                self.card['id'] = value
                with self.assertRaises(PlanningError): self.select()
        self.assertFalse(self.sent)

    def test_local_source_mismatch_blocks_before_hub_reads(self):
        with self.controller.db:
            self.controller.db.execute("UPDATE planning_hub_runs SET source_name='foreign'")
        self.rejected(); self.assertFalse(self.reads)

    def test_pending_preparation_blocks_before_hub_reads(self):
        self.a.sender.delivery.prepare(self.original.command_id, 'os', 20, hub_card=self.card)
        self.rejected(); self.assertFalse(self.reads)

if __name__ == '__main__': unittest.main()
