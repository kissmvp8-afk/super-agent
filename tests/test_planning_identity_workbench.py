"""Offline capabilities only; never use these fixtures as production auth."""
from copy import deepcopy
from dataclasses import replace
import sqlite3
import unittest

from super_agent.first_module import PlanningError
from super_agent.planning_identity_workbench import IdentityBoundPlanningWorkbench
from tests import test_planning_identity as identity_fixture


class ChoiceWorkbenchTests(unittest.TestCase):
    setUp = identity_fixture.PlanningIdentityTests.setUp
    tearDown = identity_fixture.PlanningIdentityTests.tearDown
    bind = identity_fixture.PlanningIdentityTests.bind
    proof = identity_fixture.PlanningIdentityTests.proof
    revoke = identity_fixture.PlanningIdentityTests.revoke

    def wire(self):
        binding = self.bind()
        self.evidence = self.proof(binding)
        self.hub_ref, self.proof_ref = object(), object()
        w = object.__new__(IdentityBoundPlanningWorkbench)
        w.identity, w.answers, w.gate, w.context = self.bridge, self.answers, self.gate, self.context
        w.intake = self.intake
        w.hub_answers, w.proof_source = self, self
        self.w = w
        self.bridge.verifier = self
        self.binding = binding
        return w

    def read_answer(self, reference):
        if reference is not self.hub_ref: raise ValueError('not a hub reference')
        return deepcopy(self.answer)

    def reference_for_answer(self, answer):
        return self.proof_ref

    def verify_answer(self, reference):
        if reference is not self.proof_ref: raise ValueError('not an event reference')
        return self.evidence

    def resume(self):
        return self.w.resume_from_hub('cmd','os',self.hub_ref)

    def empty(self):
        self.assertEqual(self.gate.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],0)
        self.assertEqual(self.gate.db.execute('SELECT COUNT(*) FROM planning_identity_events').fetchone()[0],0)

    def test_cross_app_choice_resumes_without_rewriting_actor(self):
        self.wire(); result=self.resume()
        self.assertEqual(result['status'],'decision_recorded')
        self.assertEqual(result['answer']['by'],'ou_decision_owner')
        self.assertNotEqual(result['answer']['by'],self.source.actor_id)
        self.assertFalse(result['execution_verified'])
        self.assertEqual(self.gate.inspect('cmd','os',context=self.context)['value'],'Windows')

    def test_text_and_missing_choice_rejected_even_with_valid_proof(self):
        self.wire()
        for choice,text in [(None,'具体答复'),(0,''),(0,' '),(True,None),(None,None)]:
            self.answer.update(choice=choice,text=text)
            with self.assertRaisesRegex(PlanningError,'option selections only'):self.resume()
            self.empty()

    def test_callback_hub_mismatch_rejected(self):
        self.wire(); self.evidence=replace(self.evidence,answer={**self.answer,'choice':1})
        with self.assertRaisesRegex(PlanningError,'differs'): self.resume()
        self.empty()

    def test_proof_json_not_treated_as_authentication(self):
        self.wire(); self.proof_ref={'verified':True}
        self.evidence={'verified':True}
        with self.assertRaises(PlanningError):self.resume()
        self.empty()

    def test_wrong_command_or_question_binding_rejected(self):
        self.wire()
        for command,key in [('other','os'),('cmd','another-key')]:
            with self.assertRaisesRegex(PlanningError,'another command or question'):
                self.w.resume_from_hub(command,key,self.hub_ref)
            self.empty()

    def test_second_batch_failure_rolls_back_first_answer(self):
        self.wire()
        with self.assertRaises(PlanningError):
            self.w.resume_batch_from_hub('cmd',[('os',self.hub_ref),('other',self.hub_ref)])
        self.empty()
        self.assertEqual(self.gate.db.execute("SELECT COUNT(*) FROM planning_identity_audit WHERE action='answer_consumed'").fetchone()[0],0)
        self.assertEqual(self.resume()['status'],'decision_recorded')

    def test_resume_failure_rolls_back_memory_evidence_and_answer(self):
        self.wire()
        self.gate.db.execute("CREATE TEMP TRIGGER fail_resume BEFORE UPDATE ON planning_answers BEGIN SELECT RAISE(ABORT,'fail'); END")
        with self.assertRaises(sqlite3.IntegrityError):self.resume()
        self.empty()
        self.assertEqual(self.knowledge.list_entries(self.context,self.scope),[])
        self.gate.db.execute('DROP TRIGGER fail_resume')
        self.assertEqual(self.resume()['status'],'decision_recorded')

    def test_repeat_cannot_resume_twice(self):
        self.wire(); self.resume()
        with self.assertRaises(PlanningError):self.resume()
        self.assertEqual(self.gate.db.execute('SELECT COUNT(*) FROM planning_identity_events').fetchone()[0],1)

    def test_revoked_binding_rejected(self):
        self.wire()
        self.gate.db.execute("UPDATE planning_identity_bindings SET state='revoked'");self.gate.db.commit()
        with self.assertRaisesRegex(PlanningError,'revoked'):self.resume()
        self.empty()

    def test_empty_duplicate_or_malformed_batch_rejected(self):
        self.wire()
        for refs in [[],None,[('os',self.hub_ref),('os',self.hub_ref)],[('os',)]]:
            with self.assertRaises(PlanningError):self.w.resume_batch_from_hub('cmd',refs)
            self.empty()

    def test_existing_hub_worker_uses_bound_workbench_for_real_local_handoff(self):
        from super_agent.planning_hub_worker import HubJobAnswers, PlanningHubWorker
        from tests.test_planning_hub_worker import FakeProtocolClient
        self.wire()
        self.w.intake, self.w.knowledge = self.intake, self.knowledge
        source = HubJobAnswers()
        self.w.hub_answers = source
        client = FakeProtocolClient()
        task = self.intake.get('cmd')
        client.jobs.append({'run':1,'token':'synthetic-only','rule':{'name':'planner'},
            'context':{'events':[{'subject':task.task_id,'source':'lab','type':'card.answered'}],
                       'answers':[deepcopy(self.answer)]}})
        # The hub lease needs a RUN authorization in force; the task itself is seeded.
        import tempfile
        from pathlib import Path
        from tests.run_control import authorize
        control = tempfile.TemporaryDirectory()
        self.addCleanup(control.cleanup)
        authorize(Path(control.name)/'control',['cmd'],[task.intent.source])
        self.intake.control_dir, self.intake.run_protocol = Path(control.name)/'control', True
        from tests.historical_planning_fixture import historical_answer_control   # and consuming the answer needs its v3 entry
        historical_answer_control(self.intake,'cmd','os',('tenant','decision-chat','ou_decision_owner'))
        worker = PlanningHubWorker(self.w,client,source,rule_name='planner',source_name='lab',
                                   initial_event_types=('planning.start',),enabled=True)
        result = worker.step(claim_id='bound-worker-claim')
        self.assertEqual(result['status'],'acknowledged')
        self.assertEqual(result['resume']['answer']['by'],'ou_decision_owner')
        self.assertFalse(result['execution_verified'])
        self.assertEqual(source._items,{})
        self.assertEqual(len(client.receipts),1)
        with self.assertRaises(PlanningError):worker.step(claim_id='bound-worker-claim')
