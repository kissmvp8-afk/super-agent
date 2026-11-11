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

Every access goes through the runtime's confined directory access, validated again
at each use: a link or an open directory anywhere between the rehearsal root and
these files ends the rehearsal instead of writing somewhere else.

Never import this from production code paths: the driver chooses it only when
the runtime is a rehearsal.
"""
import json
import os
import time
from types import SimpleNamespace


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

    def __init__(self, runtime, *, app_id, tenant, chat, operator):
        self.runtime = runtime
        runtime.path('fake-sdk', 'clicks', create=True)   # validated; makes the folders if absent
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
    def _read(self, filename):
        try:
            descriptor = self.runtime.open_file(('fake-sdk',), filename, os.O_RDONLY)
        except FileNotFoundError:
            return None
        with os.fdopen(descriptor, 'r', encoding='utf-8') as stream:
            return stream.read()

    def mode(self):
        text = self._read('send-mode.json')
        return json.loads(text)['mode'] if text is not None else 'ok'

    def sent(self):
        text = self._read('sent.jsonl')
        return [json.loads(line) for line in text.splitlines()] if text else []

    def create(self, request):
        body = request.request_body
        number = len(self.sent()) + 1
        record = {'n': number, 'receive_id': body.receive_id, 'msg_type': body.msg_type,
                  'uuid': body.uuid, 'content': json.loads(body.content), 'message_id': 'om_rehearsal_%d' % number}
        descriptor = self.runtime.open_file(('fake-sdk',), 'sent.jsonl', os.O_WRONLY | os.O_CREAT | os.O_APPEND)
        with os.fdopen(descriptor, 'a', encoding='utf-8') as stream:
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

    def _next_click(self):
        """Take the next waiting click out of the folder, or None. Validated at every call."""
        with self._sdk.runtime.directory('fake-sdk', 'clicks') as folder:
            for name in sorted(os.listdir(folder)):
                if not name.endswith('.json'):
                    continue
                descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=folder)
                with os.fdopen(descriptor, 'r', encoding='utf-8') as stream:
                    click = json.loads(stream.read())
                os.rename(name, name[:-len('.json')] + '.delivered', src_dir_fd=folder, dst_dir_fd=folder)
                return click
        return None

    def start(self):
        self._conn = object()
        while True:
            if self._sdk.listening and self._sdk.sent():
                click = self._next_click()
                if click is not None:
                    self._handler.callback(self._sdk.click_event(click))
                    continue
            time.sleep(0.05)
