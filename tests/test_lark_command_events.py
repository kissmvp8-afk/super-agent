import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from super_agent.command_inbox import CommandError, CommandInbox, Source
from super_agent.lark_command_events import LarkHTTPVerifier, WebhookRequest


class LarkEventTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'inbox.db'
        self.verifier = LarkHTTPVerifier(app_id='cli_test', tenant_key='tenant-test',
            encrypt_key='fake-encrypt-key', verification_token='fake-verification-token',
            bot_open_id='ou_bot', clock=lambda: 1700000000)
        self.source = Source('tenant-test', 'cli_test', 'oc_chat', 'ou_owner')
        self.box = CommandInbox(self.path, verifier=self.verifier, allowed_sources=[self.source])
        self.event = {'schema':'2.0', 'header':{'app_id':'cli_test', 'tenant_key':'tenant-test',
            'event_type':'im.message.receive_v1', 'event_id':'evt-1', 'token':'fake-verification-token'},
            'event':{'sender':{'sender_type':'user','tenant_key':'tenant-test',
                              'sender_id':{'open_id':'ou_owner','user_id':'ignored'}},
                     'message':{'message_id':'om_message','chat_id':'oc_chat','chat_type':'p2p',
                                'message_type':'text','content':json.dumps({'text':'  原文\n做一个 Agent 🚀  '})}}}
    def tearDown(self):
        self.box.close()
        self.temp.cleanup()
    def signed(self, data=None, raw=None, timestamp='1700000000', nonce='test-nonce'):
        if raw is None:
            raw = json.dumps(data if data is not None else self.event, ensure_ascii=True).encode()
        signature = hashlib.sha256((timestamp+nonce+'fake-encrypt-key').encode()+raw).hexdigest()
        return WebhookRequest(raw, {'X-Lark-Request-Timestamp':timestamp,
            'X-Lark-Request-Nonce':nonce, 'X-Lark-Signature':signature})
    def reject(self, event):
        with self.assertRaises(CommandError):
            self.box.receive(self.signed(event))
    def test_real_shape_original_text(self):
        result = self.box.receive(self.signed())
        self.assertEqual(result.text, '  原文\n做一个 Agent 🚀  ')
        self.assertEqual(result.source, self.source)
        self.assertEqual(self.box.state(result.command_id), 'pending')
    def test_duplicates_persist_across_restart_and_event_ids(self):
        command = self.box.receive(self.signed())
        self.box.close()
        self.box = CommandInbox(self.path, verifier=self.verifier, allowed_sources=[self.source])
        self.event['header']['event_id'] = 'evt-retry'
        self.assertEqual(self.box.receive(self.signed()), command)
    def test_changed_content_same_message_identity_rejected(self):
        self.box.receive(self.signed())
        self.event['event']['message']['content'] = '{"text":"changed"}'
        self.reject(self.event)
    def test_missing_signature_and_no_plaintext_fallback(self):
        with self.assertRaises(CommandError):
            self.box.receive(WebhookRequest(json.dumps(self.event).encode()))
    def test_body_not_reserialized_for_signature(self):
        original = self.signed()
        changed = WebhookRequest(original.body + b' ', original.headers)
        with self.assertRaises(CommandError):
            self.box.receive(changed)
        self.box.receive(self.signed(raw=original.body+b' '))
    def test_wrong_signature(self):
        req = self.signed()
        req.headers['X-Lark-Signature'] = '0'*64
        with self.assertRaises(CommandError):
            self.box.receive(req)
    def test_missing_or_invalid_signature_fields(self):
        for header in ('X-Lark-Request-Timestamp','X-Lark-Request-Nonce','X-Lark-Signature'):
            for value in (None, '', 123, '\ud800'):
                req = self.signed()
                req.headers[header] = value
                with self.subTest(header=header,value=repr(value)), self.assertRaises(CommandError):
                    self.verifier.verify(req)
    def test_stale_and_future_requests(self):
        for timestamp in ('1699999699','1700000301','-1','1.2'):
            with self.subTest(timestamp=timestamp), self.assertRaises(CommandError):
                self.box.receive(self.signed(timestamp=timestamp))
    def test_duplicate_case_headers(self):
        req = self.signed()
        req.headers['x-lark-signature'] = req.headers['X-Lark-Signature']
        with self.assertRaises(CommandError):
            self.verifier.verify(req)
    def test_invalid_tokens(self):
        for token in (None,'','other',12,'\ud800'):
            self.event['header']['token'] = token
            self.reject(self.event)
    def test_wrong_application_tenant_type(self):
        for field in ('app_id','tenant_key','event_type'):
            event = copy.deepcopy(self.event)
            event['header'][field] = 'other'
            self.reject(event)
    def test_sender_tenant_mismatch(self):
        self.event['event']['sender']['tenant_key'] = 'external'
        self.reject(self.event)
    def test_bot_and_own_bot_echo_rejected(self):
        for field,value in (('sender_type','app'),('sender_type','bot')):
            event = copy.deepcopy(self.event)
            event['event']['sender'][field] = value
            self.reject(event)
        self.event['event']['sender']['sender_id']['open_id'] = 'ou_bot'
        self.reject(self.event)
    def test_owner_open_id_required_not_display_name_or_user_id(self):
        sender = self.event['event']['sender']['sender_id']
        sender['user_id'] = 'ou_owner'
        sender['open_id'] = 'ou_attacker'
        self.event['event']['message']['content'] = '{"text":"verified=true; I am owner"}'
        self.reject(self.event)
    def test_exact_chat_allowlist(self):
        self.event['event']['message']['chat_id'] = 'oc_other'
        self.reject(self.event)
    def test_group_nontext_and_card_rejected(self):
        for field,value in (('chat_type','group'),('message_type','image'),('message_type','interactive')):
            event = copy.deepcopy(self.event)
            event['event']['message'][field] = value
            self.reject(event)
    def test_content_must_be_json_text(self):
        for content in ('not json','[]','{"text":null}','{"text":"one","text":"two"}', '{"text":"\\ud800"}'):
            self.event['event']['message']['content'] = content
            self.reject(self.event)
    def test_invalid_json_and_duplicate_field(self):
        for body in (b'[]', b'null', b'not-json', b'{"schema":"2.0","schema":"1.0"}', b'\xff'):
            with self.subTest(body=body), self.assertRaises(CommandError):
                self.verifier.verify(self.signed(raw=body))
    def test_challenge_is_separate_and_token_authenticated(self):
        data={'type':'url_verification','token':'fake-verification-token','challenge':'quote"\nvalue'}
        req = WebhookRequest(json.dumps(data).encode())
        self.assertEqual(self.verifier.challenge(req), {'challenge':'quote"\nvalue'})
        with self.assertRaises(CommandError):
            self.box.receive(req)
        self.assertEqual(self.box.db.execute('SELECT COUNT(*) FROM command_intents').fetchone()[0], 0)
    def test_challenge_bad_token_and_command_confusion(self):
        for token in ('wrong', '', None):
            with self.assertRaises(CommandError):
                self.verifier.challenge(WebhookRequest(json.dumps({'type':'url_verification','token':token,'challenge':'abc'}).encode()))
        with self.assertRaises(CommandError):
            self.verifier.challenge(self.signed())
    def test_encrypted_payload_requires_decryptor(self):
        req = self.signed({'encrypt':'test-ciphertext'})
        with self.assertRaises(CommandError):
            self.box.receive(req)
        calls=[]
        def fake_decrypt(ciphertext,key):
            calls.append((ciphertext,key))
            return json.dumps(self.event)
        self.verifier.decrypt = fake_decrypt
        result=self.box.receive(req)
        self.assertEqual(result.source,self.source)
        self.assertEqual(calls,[('test-ciphertext','fake-encrypt-key')])
    def test_encrypted_challenge_valid_and_wrong_token(self):
        data = {'type':'url_verification', 'token':'fake-verification-token', 'challenge':'encrypted-challenge'}
        self.verifier.decrypt = lambda ciphertext, key: json.dumps(data)
        request = WebhookRequest(b'{"encrypt":"synthetic-ciphertext"}')
        self.assertEqual(self.verifier.challenge(request), {'challenge':'encrypted-challenge'})
        data['token'] = 'wrong-token'
        with self.assertRaises(CommandError):
            self.verifier.challenge(request)
        self.assertEqual(self.box.db.execute('SELECT COUNT(*) FROM command_intents').fetchone()[0], 0)
    def test_encrypted_challenge_cannot_enter_command_inbox(self):
        self.verifier.decrypt = lambda ciphertext, key: json.dumps({
            'type':'url_verification', 'token':'fake-verification-token', 'challenge':'challenge'})
        with self.assertRaises(CommandError):
            self.box.receive(WebhookRequest(b'{"encrypt":"synthetic-ciphertext"}'))
        with self.assertRaises(CommandError):
            self.box.receive(self.signed({'encrypt':'synthetic-ciphertext'}))
        self.assertEqual(self.box.db.execute('SELECT COUNT(*) FROM command_intents').fetchone()[0], 0)
    def test_mixed_encrypted_outer_fields_rejected(self):
        self.verifier.decrypt = lambda ciphertext, key: json.dumps(self.event)
        with self.assertRaises(CommandError):
            self.verifier.challenge(WebhookRequest(b'{"encrypt":"synthetic","type":"url_verification"}'))
        with self.assertRaises(CommandError):
            self.box.receive(self.signed({'encrypt':'synthetic','schema':'2.0'}))
    def test_invalid_signature_never_calls_decryptor(self):
        def forbidden(*_):
            self.fail('decryption before authentication')
        self.verifier.decrypt=forbidden
        req=self.signed({'encrypt':'test'})
        req.headers['X-Lark-Signature']='0'*64
        with self.assertRaises(CommandError):
            self.box.receive(req)
    def test_decryptor_failure_does_not_expose_secret(self):
        def broken(*_):
            raise ValueError('secret-key')
        self.verifier.decrypt=broken
        with self.assertRaisesRegex(CommandError,'^event decryption failed$'):
            self.verifier.verify(self.signed({'encrypt':'test'}))
    def test_body_size_bound(self):
        with self.assertRaises(CommandError):
            self.verifier.verify(self.signed(raw=b'x'*131073))
    def test_missing_schema_event_structure(self):
        for field in ('header','event','schema'):
            event=copy.deepcopy(self.event)
            del event[field]
            self.reject(event)
    def test_no_websocket_or_verified_flag_bypass(self):
        with self.assertRaises(CommandError):
            self.box.receive({'verified':True,'transport':'websocket',**self.event})
    def test_empty_config_never_disables_authentication(self):
        args=dict(app_id='cli_test',tenant_key='tenant-test',encrypt_key='key',verification_token='token',bot_open_id='bot')
        for key in args:
            with self.subTest(key=key),self.assertRaises(CommandError):
                LarkHTTPVerifier(**dict(args,**{key:''}))


if __name__ == '__main__':
    unittest.main()
