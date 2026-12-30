import base64
import hashlib
from importlib.metadata import PackageNotFoundError, version
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from super_agent.command_inbox import CommandError, CommandInbox, Source
from super_agent.lark_command_events import LarkHTTPVerifier, WebhookRequest
from super_agent.lark_sdk_decryptor import OfficialSDKDecryptor, SDKUnavailable, SDK_VERSION


FIXTURE = json.loads((Path(__file__).parent / 'fixtures/lark-encrypted-events.json').read_text())


class SDKWrapperTests(unittest.TestCase):
    def test_missing_package_is_clear_and_no_import(self):
        with patch('super_agent.lark_sdk_decryptor.version', side_effect=PackageNotFoundError), \
             patch('super_agent.lark_sdk_decryptor.import_module') as load:
            with self.assertRaises(SDKUnavailable):
                OfficialSDKDecryptor()
            load.assert_not_called()
    def test_version_mismatch_is_not_silently_used(self):
        with patch('super_agent.lark_sdk_decryptor.version', return_value='0.0.0'), \
             patch('super_agent.lark_sdk_decryptor.import_module') as load:
            with self.assertRaises(SDKUnavailable):
                OfficialSDKDecryptor()
            load.assert_not_called()
    def test_missing_transitive_dependency_is_sanitized(self):
        with patch('super_agent.lark_sdk_decryptor.version', return_value=SDK_VERSION), \
             patch('super_agent.lark_sdk_decryptor.import_module', side_effect=ImportError('secret details')):
            with self.assertRaisesRegex(SDKUnavailable, '^official SDK AES dependencies are unavailable$'):
                OfficialSDKDecryptor()
    def make_wrapper(self, cipher):
        with patch('super_agent.lark_sdk_decryptor.version', return_value=SDK_VERSION), \
             patch('super_agent.lark_sdk_decryptor.import_module', return_value=SimpleNamespace(AESCipher=cipher)) as load:
            wrapper=OfficialSDKDecryptor()
        load.assert_called_once_with('lark_oapi.core.utils')
        return wrapper
    def test_delegates_only_regular_official_interface(self):
        calls=[]
        class FakeCipher:
            def __init__(self,key):
                calls.append(('key',key))
            def decrypt_str(self,body):
                calls.append(('ciphertext',body))
                return '原文'
        body=FIXTURE['vectors'][0]['ciphertext']
        self.assertEqual(self.make_wrapper(FakeCipher)(body,FIXTURE['key']), '原文')
        self.assertEqual(calls,[('key',FIXTURE['key']),('ciphertext',body)])
    def test_invalid_base64_or_length_never_calls_sdk(self):
        def forbidden(_):
            self.fail('invalid input reached SDK')
        wrapper=self.make_wrapper(forbidden)
        for value in ('', 'not-base64!', ' '*64, base64.b64encode(b'x'*16).decode(), base64.b64encode(b'x'*33).decode()):
            with self.subTest(value=value), self.assertRaises(CommandError):
                wrapper(value,FIXTURE['key'])
    def test_invalid_plaintext_and_sdk_errors_sanitized(self):
        for result in (None,b'bytes','', '\ud800', RuntimeError('secret-key')):
            class FakeCipher:
                def __init__(self,_):
                    pass
                def decrypt_str(self,_):
                    if isinstance(result,Exception):
                        raise result
                    return result
            with self.subTest(result=repr(result)), self.assertRaisesRegex(CommandError,'^official SDK event decryption failed$'):
                self.make_wrapper(FakeCipher)(FIXTURE['vectors'][0]['ciphertext'], FIXTURE['key'])


class IndependentVectorTests(unittest.TestCase):
    def test_fixture_decrypts_with_existing_cryptography(self):
        try:
            from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
            from cryptography.hazmat.primitives.padding import PKCS7
        except ImportError:
            self.skipTest('independent cryptography verifier not installed; no auto-install')
        for vector in FIXTURE['vectors']:
            raw=base64.b64decode(vector['ciphertext'],validate=True)
            decryptor=Cipher(algorithms.AES(hashlib.sha256(FIXTURE['key'].encode()).digest()),modes.CBC(raw[:16])).decryptor()
            padded=decryptor.update(raw[16:])+decryptor.finalize()
            unpad=PKCS7(128).unpadder()
            plain=unpad.update(padded)+unpad.finalize()
            self.assertEqual(plain.decode(),vector['plaintext'])


class OfficialSDKInteropTests(unittest.TestCase):
    def setUp(self):
        try:
            version('lark-oapi')
        except PackageNotFoundError:
            self.skipTest('official lark-oapi absent; genuine SDK interoperability NOT verified')
        self.decryptor=OfficialSDKDecryptor()
    def verifier(self):
        return LarkHTTPVerifier(app_id='cli_fixture',tenant_key='fixture-tenant',
            encrypt_key=FIXTURE['key'],verification_token=FIXTURE['token'],bot_open_id='ou_fixture_bot',
            decrypt=self.decryptor,clock=lambda:1700000000)
    def test_real_sdk_decrypts_both_independent_vectors(self):
        for vector in FIXTURE['vectors']:
            self.assertEqual(self.decryptor(vector['ciphertext'],FIXTURE['key']),vector['plaintext'])
    def test_real_sdk_encrypted_challenge(self):
        body=json.dumps({'encrypt':FIXTURE['vectors'][0]['ciphertext']}).encode()
        self.assertEqual(self.verifier().challenge(WebhookRequest(body)),{'challenge':'synthetic-challenge'})
    def test_real_sdk_signed_encrypted_message_enters_inbox_once(self):
        body=json.dumps({'encrypt':FIXTURE['vectors'][1]['ciphertext']}).encode()
        signature=hashlib.sha256(('1700000000nonce'+FIXTURE['key']).encode()+body).hexdigest()
        request=WebhookRequest(body,{'X-Lark-Request-Timestamp':'1700000000',
            'X-Lark-Request-Nonce':'nonce','X-Lark-Signature':signature})
        with tempfile.TemporaryDirectory() as directory:
            inbox=CommandInbox(Path(directory)/'inbox.db',verifier=self.verifier(),
                allowed_sources=[Source('fixture-tenant','cli_fixture','oc_fixture_chat','ou_fixture_owner')])
            try:
                first=inbox.receive(request)
                self.assertEqual(first.text,'  本地加密测试\n保留原文 🚀  ')
                self.assertEqual(inbox.receive(request),first)
            finally:
                inbox.close()


if __name__ == '__main__':
    unittest.main()
