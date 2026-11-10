"""In-process stand-in for the Lark SDK, for the isolated rehearsal only.

It never opens a socket. It offers just the calls the queue driver makes:
Client.builder()... .build() with im.v1.message.create, JSON.marshal,
EventDispatcherHandler.builder()..., ws.Client with start(), and the request
classes the sender builds. What it does is scripted from files inside the
rehearsal root, so a test or an operator decides every outcome:

  <root>/fake-sdk/send-mode.json   {"mode": "ok" | "timeout" | "reject" | "wrong-chat"}
  <root>/fake-sdk/sent.jsonl       one line per create() call, written BEFORE it
                                   answers, so an unknown outcome still counts
  <root>/fake-sdk/clicks/*.json    {"choice": 0, "event_id": "..."}: the owner
                                   pressing a button on the last card sent

Never import this from production code paths: the driver chooses it only when
the runtime is a rehearsal.
"""
import json
import os
from pathlib import Path
import stat
import time
from types import SimpleNamespace
from resource_review_runtime import check_local_path, RuntimeConfigError


def _open(path, flags):
    check_local_path(path)
    descriptor = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    info = os.fstat(descriptor)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        os.close(descriptor)
        raise RuntimeConfigError('regular unlinked rehearsal file required')
    return descriptor


def _text(path):
    with os.fdopen(_open(path, os.O_RDONLY), 'r', encoding='utf-8') as stream:
        return stream.read()


class _Builder:
    """Accepts any chained setter calls and remembers them as attributes."""

    def __init__(self, kind):
        self._kind, self._values = kind, {}

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        if name == 'build':
            return lambda: SimpleNamespace(**self._values)

        def setter(value=None, *rest):
            self._values[name] = value
            return self
        return setter


class _Request:
    @staticmethod
    def builder():
        return _Builder('request')


class CreateMessageRequest(_Request):
    pass


class CreateMessageRequestBody(_Request):
    pass


REQUEST_TYPES = (CreateMessageRequest, CreateMessageRequestBody)


class P2CardActionTriggerResponse:
    def __init__(self, data=None):
        self.data = data


class FakeSDK:
    LARK_DOMAIN = 'rehearsal'
    LogLevel = SimpleNamespace(ERROR='ERROR')
    P2CardActionTriggerResponse = P2CardActionTriggerResponse
    request_types = REQUEST_TYPES

    def __init__(self, root, *, app_id, tenant, chat, operator):
        check_local_path(root, tree=True)
        self.directory = Path(root) / 'fake-sdk'
        self.directory.mkdir(mode=0o700, exist_ok=True)
        (self.directory / 'clicks').mkdir(mode=0o700, exist_ok=True)
        self.app_id, self.tenant, self.chat, self.operator = app_id, tenant, chat, operator
        self.listening = False
        sdk = self
        self.JSON = SimpleNamespace(marshal=lambda event: json.dumps(event, ensure_ascii=False))
        self.Client = SimpleNamespace(builder=lambda: _ClientBuilder(sdk))
        self.EventDispatcherHandler = SimpleNamespace(builder=lambda *_: _HandlerBuilder())
        self.ws = SimpleNamespace(Client=lambda *args, **kwargs: _Socket(sdk, kwargs['event_handler']))

    def mark_listening(self):
        """The driver is ready for an answer: clicks waiting in the folder may now arrive.

        A real owner cannot press a button before the card is delivered and bound, or
        before the listener exists; this keeps scripted clicks from racing the driver.
        """
        self.listening = True

    # -- scripted outcomes ---------------------------------------------------
    def mode(self):
        path = self.directory / 'send-mode.json'
        check_local_path(path)
        return json.loads(_text(path))['mode'] if path.exists() else 'ok'

    def sent(self):
        path = self.directory / 'sent.jsonl'
        check_local_path(path)
        return [json.loads(line) for line in _text(path).splitlines()] if path.exists() else []

    def create(self, request):
        body = request.request_body
        number = len(self.sent()) + 1
        record = {'n': number, 'receive_id': body.receive_id, 'msg_type': body.msg_type,
                  'uuid': body.uuid, 'content': json.loads(body.content), 'message_id': 'om_rehearsal_%d' % number}
        with os.fdopen(_open(self.directory / 'sent.jsonl', os.O_WRONLY | os.O_APPEND | os.O_CREAT), 'a', encoding='utf-8') as stream:
            stream.write(json.dumps(record, ensure_ascii=False) + '\n')
            stream.flush()
            os.fsync(stream.fileno())
        mode = self.mode()
        if mode == 'timeout':
            raise TimeoutError('rehearsal: no answer from the platform')
        if mode == 'reject':
            return SimpleNamespace(success=lambda: False, data=None)
        chat = 'oc_another_chat' if mode == 'wrong-chat' else self.chat
        return SimpleNamespace(success=lambda: True, data=SimpleNamespace(
            message_id=record['message_id'], chat_id=chat, msg_type='interactive', deleted=False,
            sender=SimpleNamespace(tenant_key=self.tenant)))

    def click_event(self, click):
        card = self.sent()[-1]
        buttons = next(element['actions'] for element in card['content']['elements'] if element['tag'] == 'action')
        return {'schema': '2.0',
                'header': {'event_type': 'card.action.trigger', 'app_id': self.app_id,
                           'tenant_key': self.tenant, 'event_id': click['event_id']},
                'event': {'host': 'im_message',
                          'operator': {'tenant_key': self.tenant, 'open_id': click.get('operator', self.operator)},
                          'context': {'open_message_id': card['message_id'], 'open_chat_id': self.chat},
                          'action': {'value': {'card': buttons[0]['value']['card'], 'choice': click['choice']}}}}


class _ClientBuilder(_Builder):
    def __init__(self, sdk):
        super().__init__('client')
        self._sdk = sdk

    def __getattr__(self, name):
        if name == 'build':
            sdk = self._sdk
            return lambda: SimpleNamespace(im=SimpleNamespace(v1=SimpleNamespace(
                message=SimpleNamespace(create=sdk.create))))
        return super().__getattr__(name)


class _HandlerBuilder:
    def __init__(self):
        self.callback = None

    def register_p2_card_action_trigger(self, callback):
        self.callback = callback
        return self

    def build(self):
        return self


class _Socket:
    """ws.Client: becomes connected when started, then delivers scripted clicks."""

    def __init__(self, sdk, handler):
        self._sdk, self._handler, self._conn = sdk, handler, None

    def start(self):
        self._conn = object()
        clicks = self._sdk.directory / 'clicks'
        while True:
            for path in sorted(clicks.glob('*.json')) if self._sdk.listening and self._sdk.sent() else ():
                click = json.loads(_text(path))
                path.rename(path.with_suffix('.delivered'))
                self._handler.callback(self._sdk.click_event(click))
            time.sleep(0.05)
