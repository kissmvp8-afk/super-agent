"""Offline, signed HTTP event adapter. No listener, credentials or SDK dependency.

Protocol checked against larksuite/oapi-sdk-python 0d9749a. This deliberately
requires both an Encrypt Key signature and Verification Token for HTTP commands.
It is NOT suitable for WebSocket payloads; their trust comes from the SDK session.
"""
from dataclasses import dataclass, field
import hashlib
import hmac
import json
import re
import time

from .command_inbox import CommandError, Source, VerifiedIntent


@dataclass(frozen=True, repr=False)
class WebhookRequest:
    body: bytes
    headers: dict = field(default_factory=dict)


def _text(value, name, limit=256):
    if type(value) is not str or not value.strip() or len(value) > limit:
        raise CommandError('invalid ' + name)
    try:
        value.encode('utf-8')
    except UnicodeEncodeError:
        raise CommandError('invalid Unicode in ' + name) from None
    return value


def _object(value):
    if type(value) is not dict:
        raise CommandError('event object required')
    return value


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise CommandError('duplicate JSON field')
        result[key] = value
    return result


def _json(raw):
    try:
        return _object(json.loads(raw, object_pairs_hook=_pairs,
                                 parse_constant=lambda _: (_ for _ in ()).throw(ValueError())))
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise CommandError('invalid JSON object') from None


class LarkHTTPVerifier:
    """Trusted startup configuration only. Use with CommandInbox.receive.

    decrypt is optional callable(ciphertext, encrypt_key)->plaintext str, preferably
    official AESCipher.decrypt_str; no decryption fallback. Secrets remain in memory.
    Do not log requests or verifier attributes. max_skew is local anti-replay policy,
    not a platform-specified guarantee; duplicate deliveries still use inbox identity.
    """
    def __init__(self, *, app_id, tenant_key, encrypt_key, verification_token,
                 bot_open_id, decrypt=None, clock=time.time, max_skew=300):
        self.app_id = _text(app_id, 'application')
        self.tenant_key = _text(tenant_key, 'tenant')
        self.bot_open_id = _text(bot_open_id, 'bot identity')
        self._key = _text(encrypt_key, 'Encrypt Key', 1024)
        self._token = _text(verification_token, 'Verification Token', 1024)
        if type(max_skew) is not int or not 1 <= max_skew <= 300:
            raise CommandError('max_skew must be 1 to 300 seconds')
        self.max_skew = max_skew
        self.clock = clock
        self.decrypt = decrypt

    def _request(self, request):
        if type(request) is not WebhookRequest or type(request.body) is not bytes or not 0 < len(request.body) <= 131072:
            raise CommandError('bounded raw request bytes required')
        return request.body

    def _signed(self, request):
        body = self._request(request)
        if type(request.headers) is not dict:
            raise CommandError('HTTP headers required')
        headers = {}
        for key, value in request.headers.items():
            if type(key) is not str or type(value) is not str:
                raise CommandError('invalid HTTP headers')
            key = key.lower()
            if key in headers:
                raise CommandError('duplicate HTTP header')
            headers[key] = value
        timestamp = _text(headers.get('x-lark-request-timestamp'), 'timestamp', 20)
        nonce = _text(headers.get('x-lark-request-nonce'), 'nonce')
        signature = _text(headers.get('x-lark-signature'), 'signature', 64)
        if not re.fullmatch(r'[0-9]{1,12}', timestamp) or not re.fullmatch(r'[0-9a-f]{64}', signature):
            raise CommandError('invalid signature fields')
        if abs(self.clock() - int(timestamp)) > self.max_skew:
            raise CommandError('request outside allowed time window')
        expected = hashlib.sha256((timestamp + nonce + self._key).encode('utf-8') + body).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise CommandError('invalid event signature')
        return self._decoded(body)

    def _decoded(self, body):
        outer = _json(body)
        if 'encrypt' not in outer:
            return outer
        if set(outer) != {'encrypt'} or self.decrypt is None:
            raise CommandError('encrypted request needs the configured SDK decryptor')
        ciphertext = _text(outer['encrypt'], 'encrypted body', 131072)
        try:
            plain = self.decrypt(ciphertext, self._key)
            _text(plain, 'decrypted body', 131072)
            return _json(plain)
        except Exception:
            raise CommandError('event decryption failed') from None

    def _verify_token(self, value):
        value = _text(value, 'event token', 1024)
        if not hmac.compare_digest(value.encode('utf-8'), self._token.encode('utf-8')):
            raise CommandError('invalid event token')

    def challenge(self, request):
        """Token-authenticated URL verification only; never calls inbox or module.

        SDK challenge flow does not require HTTP signature. This separate method
        validates configured token, optionally decrypts, and serializes safely.
        A valid challenge is not an authenticated command or a deployment result.
        """
        data = self._decoded(self._request(request))
        if data.get('type') != 'url_verification':
            raise CommandError('not a URL verification request')
        self._verify_token(data.get('token'))
        challenge = _text(data.get('challenge'), 'challenge', 4096)
        return {'challenge': challenge}

    def verify(self, request):
        data = self._signed(request)
        if data.get('schema') != '2.0':
            raise CommandError('only v2 message events supported')
        header = _object(data.get('header'))
        self._verify_token(header.get('token'))
        if (header.get('app_id') != self.app_id or header.get('tenant_key') != self.tenant_key
                or header.get('event_type') != 'im.message.receive_v1'):
            raise CommandError('event application, tenant or type mismatch')
        _text(header.get('event_id'), 'event identity')
        event = _object(data.get('event'))
        sender = _object(event.get('sender'))
        message = _object(event.get('message'))
        sender_id = _object(sender.get('sender_id'))
        actor = _text(sender_id.get('open_id'), 'sender open_id')
        if (sender.get('sender_type') != 'user' or sender.get('tenant_key') != self.tenant_key
                or actor == self.bot_open_id):
            raise CommandError('only local human sender events are accepted')
        if message.get('chat_type') != 'p2p' or message.get('message_type') != 'text':
            raise CommandError('only private text intents are accepted')
        # Preserve decoded text exactly; never inspect body for actor/approval claims.
        content = _json(_text(message.get('content'), 'message content', 100000))
        text = _text(content.get('text'), 'intent text', 20000)
        source = Source(self.tenant_key, self.app_id,
                        _text(message.get('chat_id'), 'chat'), actor)
        return VerifiedIntent(source, _text(message.get('message_id'), 'message identity'), text)
