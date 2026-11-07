"""Real local Athena entry code with simulated transports. No external sends."""
from dataclasses import asdict, replace
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from super_agent.action_preflight import ActionPreflight, PreflightError
from super_agent.athena_active_task import ScopedActiveTask
from super_agent.athena_active_runtime import ProductionActiveRuntime
from super_agent.first_module import PlanningError
from super_agent.knowledge import Scope
from super_agent.preflight_bindings import ReuseCheckBinding
from tests import test_athena_active_task as fixture
from tests.test_action_preflight import FixtureGitHub


class AthenaPreflightEntryTests(unittest.TestCase):
    def setUp(self):
        # Use the original tested fixture construction without inheriting its tests.
        self.setUpBase=fixture.ActiveTaskTests.setUpBase.__get__(self)
        fixture.ActiveTaskTests.setUp(self)
        self.github=FixtureGitHub(lambda:1000)
        self.gate=ActionPreflight(self.path,github_search=self.github,clock=lambda:1000)
        self.scope=Scope(**self.policy['scope'])
        self.binding=ReuseCheckBinding(self.gate,self.a.workbench.context,self.scope,'sqlite')
        self.controller=ScopedActiveTask(self.a,self.h,policy=self.policy,emit_event=self.controller.emit,
            next_card=self.controller.next_card,enabled=True,reuse_binding=self.binding)
    def tearDown(self):
        self.gate.close();fixture.ActiveTaskTests.tearDown(self)
    def test_active_prepare_checks_then_claims_before_event_or_send(self):
        result=self.controller.prepare()
        self.assertEqual(result['status'],'prepared')
        self.assertEqual(self.github.calls,['sqlite'])
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM action_preflight_claims').fetchone()[0],1)
        self.assertFalse(self.events);self.assertFalse(self.sent)
        self.controller.publish_question()
        self.assertEqual(len(self.events),1);self.assertFalse(self.sent)
    def test_failed_search_does_not_consume_activation_and_can_be_rechecked(self):
        self.github.error=TimeoutError('simulated failure')
        with self.assertRaises(PlanningError):self.controller.prepare()
        self.assertIsNone(self.controller.db.execute('SELECT * FROM athena_active_task').fetchone())
        self.assertEqual(self.a.workbench.intake.get(self.original.command_id).state,'awaiting_planning')
        self.assertFalse(self.events);self.assertFalse(self.sent)
        self.github.error=None
        self.assertEqual(self.controller.prepare()['status'],'prepared')
    def test_removing_config_after_failed_search_cannot_bypass_durable_guard(self):
        self.github.error=TimeoutError('simulated failure')
        with self.assertRaises(PlanningError):self.controller.prepare()
        other=ScopedActiveTask(self.a,self.h,policy=self.policy,emit_event=self.controller.emit,
            next_card=self.controller.next_card,enabled=True)
        with self.assertRaises(PreflightError):other.prepare()
        self.assertFalse(self.events);self.assertFalse(self.sent)
        self.assertEqual(self.a.workbench.intake.get(self.original.command_id).state,'awaiting_planning')
    def test_wrong_project_is_rejected_before_transfer(self):
        from super_agent.knowledge import AccessContext
        other=Scope('project','other')
        binding=ReuseCheckBinding(self.gate,AccessContext(self.owner.tenant_id,self.owner.actor_id,{other}),other,'sqlite')
        with self.assertRaises(PlanningError):
            ScopedActiveTask(self.a,self.h,policy=self.policy,emit_event=lambda e:True,next_card=lambda:None,
                             enabled=True,reuse_binding=binding)
        self.assertFalse(self.github.calls)
    def pairing_and_roles(self):
        pairing=dict(kind='user_confirmed_installation',platform_cross_app_user_id_verified=False,
                     owner=asdict(self.owner),endpoint=asdict(self.endpoint),operator='ou_decision_owner',chat='oc_owner',
                     command_bot_open_id='ou_bot',confirmation_reference='fixture',authority='test-authority')
        roles={'channel':{'name':'athena'},'worker':{'name':'planning'},'source':{'name':'lab'}}
        return pairing,roles
    def test_production_entry_rejects_simulation_before_transport_construction(self):
        pairing,roles=self.pairing_and_roles()
        with patch('super_agent.athena_active_runtime.HubBindings',side_effect=AssertionError('no transport')):
            with self.assertRaises(PlanningError):
                ProductionActiveRuntime(self.path,pairing=pairing,policy=self.policy,roles=roles,api=object(),
                    inbox_path='unused',intake_path='unused',rule_name='planner',hub_url='http://127.0.0.1:1',
                    connection_ready=lambda:False,enabled=True,reuse_binding=self.binding)
    def test_production_constructor_threads_observed_binding_to_real_controller(self):
        # The observed branch below still uses fixtures. It does not verify any
        # real service, credential, API search or deployment.
        self.gate.close();self.github.simulated=False
        self.gate=ActionPreflight(self.path,github_search=self.github,mode='observed',clock=lambda:1000)
        binding=replace(self.binding,gate=self.gate)
        pairing,roles=self.pairing_and_roles()
        transports=SimpleNamespace(worker=object(),channel=object(),emit=self.controller.emit,next_card=self.controller.next_card)
        with patch('super_agent.athena_active_runtime.HubBindings',return_value=transports), \
             patch('super_agent.athena_active_runtime.BoundLarkSender',return_value=object()), \
             patch('super_agent.athena_active_runtime.AthenaPlanningAssembly',return_value=self.a), \
             patch('super_agent.athena_active_runtime.HermesPlanningHandoff',return_value=self.h):
            runtime=ProductionActiveRuntime(self.path,pairing=pairing,policy=self.policy,roles=roles,api=object(),
                inbox_path='unused',intake_path='unused',rule_name='planner',hub_url='http://127.0.0.1:1',
                connection_ready=lambda:False,enabled=True,reuse_binding=binding)
        self.assertIs(runtime.active.reuse_binding,binding)
        self.assertFalse(self.github.calls)
        self.assertEqual(runtime.active.prepare()['status'],'prepared')
        self.assertFalse(self.events);self.assertFalse(self.sent)


if __name__=='__main__':unittest.main()
