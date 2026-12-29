"""What the owner sees on a queued review card, and that it is sent once."""
import json
import unittest
from types import SimpleNamespace as N
from unittest.mock import Mock

from super_agent.first_module import PlanningError
from super_agent.knowledge import AccessContext, Scope
from super_agent.planning_identity import DecisionEndpoint
from resource_decision_bridge import candidate_question, ASK_TITLE
from resource_lark_sender import ResourceLarkSender

try:
    import lark_oapi  # noqa: F401
    SDK = True
except ImportError:
    SDK = False


@unittest.skipUnless(SDK, 'official SDK request classes required')
class CardTests(unittest.TestCase):
    def setUp(self):
        scope = Scope('project', 'super-agent')
        context = AccessContext('owner-local', 'installation-owner', frozenset([scope]))
        self.candidate = {'id': 'a' * 64, 'repository': 'example-owner/example-repo', 'revision': 'b' * 40,
                          'summary': 'internal collection note', 'category': 'unclassified',
                          'license_id': 'Apache-2.0', 'analysis_source': 'GitHub observed metadata', 'state': 'pending'}
        analysis = {'response': '完整分析：仍需核实许可证与维护状况。', 'can_do': '在终端协助写代码',
                    'advantages': '开源，便于定制'}
        self.question = candidate_question(context, scope, self.candidate, analysis)
        self.api = Mock()
        self.api.im.v1.message.create.return_value = N(success=lambda: True, data=N(
            chat_id='chat', msg_type='interactive', deleted=False, sender=N(tenant_key='tenant')))

    def sender(self, **overrides):
        arguments = dict(endpoint=DecisionEndpoint('hub', 'lark', 'tenant', 'athena'), operator='ou_owner',
                         chat='chat', question=self.question, connection_ready=lambda: True,
                         display_info=self.question['display_info'])
        arguments.update(overrides)
        return ResourceLarkSender(self.api, **arguments)

    def body(self, card=9):
        return {'header': {'title': {'tag': 'plain_text', 'content': ASK_TITLE}},
                'elements': [{'tag': 'action', 'actions': [
                    {'tag': 'button', 'text': {'tag': 'plain_text', 'content': label},
                     'value': {'card': card, 'choice': index}}
                    for index, label in enumerate(self.question['options'])]}]}

    def payload(self):
        return json.loads(self.api.im.v1.message.create.call_args.args[0].request_body.content)

    def test_body_shows_only_the_two_fields_and_three_choices(self):
        self.sender()(self.body())
        payload = self.payload()
        self.assertEqual(payload['header'], {'title': {'tag': 'plain_text', 'content': '资源库候选审核'}})
        self.assertEqual([element['tag'] for element in payload['elements']], ['div', 'action'])
        self.assertEqual(payload['elements'][0]['text'],
                         {'tag': 'plain_text', 'content': '能干什么：在终端协助写代码\n优点：开源，便于定制'})
        self.assertEqual([button['text']['content'] for button in payload['elements'][1]['actions']],
                         ['入库', '拒绝', '稍后看'])
        shown = json.dumps(payload, ensure_ascii=False)
        for hidden in ('resource-choice', 'example-owner', 'b' * 40, 'Apache-2.0', '完整分析', 'internal collection'):
            self.assertNotIn(hidden, shown)
        self.assertEqual(self.api.im.v1.message.create.call_count, 1)

    def test_card_without_bound_display_fields_is_not_sent(self):
        for overrides in (dict(display_info=None), dict(display_info={'can_do': '别的说法', 'advantages': '开源，便于定制'}),
                          dict(display_info={'can_do': '在终端协助写代码'}), dict(connection_ready=lambda: False)):
            with self.assertRaises(PlanningError):
                self.sender(**overrides)(self.body())
        self.api.im.v1.message.create.assert_not_called()

    def test_a_card_titled_with_the_question_text_is_not_sent(self):
        # The planning delivery titles the card with the fixed ask title; anything else is not our card.
        body = self.body()
        body['header']['title']['content'] = self.question['text']
        with self.assertRaises(PlanningError):
            self.sender()(body)
        self.api.im.v1.message.create.assert_not_called()

    def test_altered_body_is_not_sent(self):
        body = self.body()
        body['elements'][0]['actions'].append({'tag': 'button', 'text': {'tag': 'plain_text', 'content': '运行'},
                                               'value': {'card': 9, 'choice': 3}})
        with self.assertRaises(PlanningError):
            self.sender()(body)
        self.api.im.v1.message.create.assert_not_called()

    def test_failed_or_unconfirmed_send_is_reported_and_not_repeated(self):
        outcomes = [dict(side_effect=TimeoutError('no response')),
                    dict(return_value=N(success=lambda: False, data=None)),
                    dict(return_value=N(success=lambda: True, data=N(chat_id='another-chat', msg_type='interactive',
                                                                    deleted=False, sender=N(tenant_key='tenant'))))]
        for outcome in outcomes:
            self.api.im.v1.message.create.reset_mock(return_value=True, side_effect=True)
            self.api.im.v1.message.create.configure_mock(**outcome)
            with self.assertRaises(PlanningError) as raised:
                self.sender()(self.body())
            self.assertIn('no retry', str(raised.exception))
            self.assertEqual(self.api.im.v1.message.create.call_count, 1)

    def test_same_card_always_uses_the_same_platform_idempotency_key(self):
        self.sender()(self.body())
        first = self.api.im.v1.message.create.call_args.args[0].request_body.uuid
        self.sender()(self.body())
        self.assertEqual(self.api.im.v1.message.create.call_args.args[0].request_body.uuid, first)
        self.sender()(self.body(card=10))
        self.assertNotEqual(self.api.im.v1.message.create.call_args.args[0].request_body.uuid, first)


if __name__ == '__main__':
    unittest.main()
