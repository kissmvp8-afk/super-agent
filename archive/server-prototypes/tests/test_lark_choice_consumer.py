"""Synthetic callback composition, no live transport or credentials."""
from copy import deepcopy
import threading
import unittest
from super_agent.lark_choice_consumer import LarkChoiceConsumer
from super_agent.first_module import PlanningError
from tests import test_lark_choice_evidence as evidence_tests

class ChoiceConsumerTests(unittest.TestCase):
    setUp=evidence_tests.ChoiceEvidenceTests.setUp
    tearDown=evidence_tests.ChoiceEvidenceTests.tearDown
    bind=evidence_tests.ChoiceEvidenceTests.bind
    proof=evidence_tests.ChoiceEvidenceTests.proof
    open_store=evidence_tests.ChoiceEvidenceTests.open_store

    def consumer(self,sink,enabled=True):
        return LarkChoiceConsumer(str(self.path),endpoint=self.endpoint,
            owner_open_id='ou_decision_owner',chat_id='oc_owner',authority='trusted-verifier',
            hub_sink=sink,enabled=enabled)

    def test_forward_once_minimal_and_restart_dedup(self):
        calls=[]
        def sink(data): calls.append(data);return True
        self.assertEqual(self.consumer(sink).receive_sdk_callback(self.event)['status'],'accepted_by_hub')
        self.assertEqual(self.consumer(sink).receive_sdk_callback(self.event)['status'],'already_accepted')
        self.assertEqual(len(calls),1)
        self.assertNotIn('token',str(calls));self.assertNotIn('never-store',str(calls))
        self.assertEqual(calls[0]['message_ref'],'om_delivered')

    def test_uncertain_never_retried(self):
        for outcome in ('raise','false'):
            event=deepcopy(self.event);event['header']['event_id']=outcome
            event['event']['context']['open_message_id']='om_'+outcome
            calls=[]
            def sink(data):
                calls.append(data)
                if outcome=='raise':raise RuntimeError('secret upstream text')
                return False
            for _ in range(2):
                with self.assertRaises(PlanningError) as error:self.consumer(sink).receive_sdk_callback(event)
                self.assertNotIn('secret',str(error.exception).replace('non-secret',''))
            self.assertEqual(len(calls),1)

    def test_reject_text_wrong_source_and_disabled_before_sink(self):
        calls=[]
        consumer=self.consumer(lambda d:calls.append(d))
        event=deepcopy(self.event);event['event']['action']['input_value']='text'
        with self.assertRaises(PlanningError):consumer.receive_sdk_callback(event)
        event=deepcopy(self.event);event['event']['operator']['open_id']='ou_intruder'
        with self.assertRaises(PlanningError):consumer.receive_sdk_callback(event)
        with self.assertRaises(PlanningError):self.consumer(lambda d:calls.append(d),False).receive_sdk_callback(self.event)
        self.assertEqual(calls,[])

    def test_concurrent_duplicate_does_not_forward_twice(self):
        entered=threading.Event();release=threading.Event();calls=[];errors=[]
        def sink(data):calls.append(data);entered.set();release.wait(3);return True
        consumer=self.consumer(sink)
        def run():
            try:consumer.receive_sdk_callback(self.event)
            except Exception as e:errors.append(e)
        thread=threading.Thread(target=run);thread.start()
        try:
            self.assertTrue(entered.wait(3))
            with self.assertRaises(PlanningError):consumer.receive_sdk_callback(self.event)
        finally:release.set();thread.join(3)
        self.assertFalse(errors);self.assertEqual(len(calls),1)

    def test_changed_replay_rejected_even_after_delivery(self):
        consumer=self.consumer(lambda d:True);consumer.receive_sdk_callback(self.event)
        changed=deepcopy(self.event);changed['event']['action']['value']['choice']=1
        with self.assertRaises(PlanningError):consumer.receive_sdk_callback(changed)

    def test_official_sdk_existing_builder_and_serialization(self):
        # Same rule as the other Lark SDK tests: only the pinned SDK in
        # requirements/ci.txt is supported; CI installs it, so CI never skips.
        from importlib.metadata import PackageNotFoundError, version
        try:
            if version('lark-oapi') != '1.7.5': self.skipTest('compatible SDK unavailable')
        except PackageNotFoundError:
            self.skipTest('lark-oapi 1.7.5 not installed (pip install -r requirements/ci.txt)')
        import lark_oapi as lark
        from lark_oapi.event.callback.model.p2_card_action_trigger import P2CardActionTrigger
        calls=[]
        def sink(data):calls.append(data);return True
        consumer=self.consumer(sink)
        builder=lark.EventDispatcherHandler.builder('','')
        self.assertIs(consumer.attach_to_builder(builder),builder)
        with self.assertRaises(Exception):consumer.attach_to_builder(builder)
        # Exercise the pinned SDK's real model/processor; no socket constructed.
        processor=builder._callback_processor_map['p2.card.action.trigger']
        response=processor.do(P2CardActionTrigger(self.event))
        self.assertIsNone(response.card);self.assertIsNone(response.toast)
        self.assertEqual(len(calls),1)
        builder.build()

    def test_different_event_same_card_is_not_forwarded_again(self):
        calls=[];consumer=self.consumer(lambda d:(calls.append(d) or True))
        consumer.receive_sdk_callback(self.event)
        event=deepcopy(self.event);event['header']['event_id']='second-click';event['event']['action']['value']['choice']=1
        self.assertEqual(self.consumer(lambda d:(calls.append(d) or True)).receive_sdk_callback(event)['status'],'choice_already_recorded')
        self.assertEqual(len(calls),1)
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM lark_choice_forwarding').fetchone()[0],1)

    def test_different_event_after_uncertainty_never_retries_card(self):
        calls=[]
        def sink(data):calls.append(data);return False
        with self.assertRaises(PlanningError):self.consumer(sink).receive_sdk_callback(self.event)
        event=deepcopy(self.event);event['header']['event_id']='new-event'
        with self.assertRaises(PlanningError):self.consumer(sink).receive_sdk_callback(event)
        self.assertEqual(len(calls),1)

    def test_upgrade_without_card_claim_preserves_old_acceptance(self):
        calls=[];self.consumer(lambda d:(calls.append(d) or True)).receive_sdk_callback(self.event)
        self.store.db.execute('DROP TABLE lark_choice_card_claims');self.store.db.commit()
        event=deepcopy(self.event);event['header']['event_id']='post-upgrade'
        result=self.consumer(lambda d:(calls.append(d) or True)).receive_sdk_callback(event)
        self.assertEqual(result['status'],'choice_already_recorded');self.assertEqual(len(calls),1)
