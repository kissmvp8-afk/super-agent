"""Command-only SDK callback bridge. Never expose receive_sdk_event as an HTTP API.

Authentication is provided by the official SDK's authenticated WebSocket session,
not by fields in the event. Construction/import never connects or sends messages.
"""
from importlib.metadata import version

from .command_inbox import CommandError, CommandInbox, Source, VerifiedIntent
from .lark_command_events import _json, _object, _text
from .lark_sdk_decryptor import SDK_VERSION


class _CallbackVerifier:
    def __init__(self, app_id, tenant_key, bot_open_id):
        self.app_id = _text(app_id, 'application')
        self.tenant_key = _text(tenant_key, 'tenant')
        self.bot_open_id = _text(bot_open_id, 'bot identity')

    def verify(self, data):
        data = _object(data)
        header = _object(data.get('header'))
        if (data.get('schema') != '2.0' or header.get('app_id') != self.app_id
                or header.get('tenant_key') != self.tenant_key
                or header.get('event_type') != 'im.message.receive_v1'):
            raise CommandError('unexpected SDK event scope')
        _text(header.get('event_id'), 'event identity')
        event = _object(data.get('event'))
        sender = _object(event.get('sender'))
        message = _object(event.get('message'))
        actor = _text(_object(sender.get('sender_id')).get('open_id'), 'sender')
        if (sender.get('sender_type') != 'user' or sender.get('tenant_key') != self.tenant_key
                or actor == self.bot_open_id or message.get('chat_type') != 'p2p'
                or message.get('message_type') != 'text'):
            raise CommandError('only local human private text accepted')
        content = _json(_text(message.get('content'), 'content', 100000))
        return VerifiedIntent(Source(self.tenant_key, self.app_id,
                              _text(message.get('chat_id'), 'chat'), actor),
                              _text(message.get('message_id'), 'message'),
                              _text(content.get('text'), 'intent text', 20000))


class LarkWSCommandBridge:
    """Trusted process wiring only; callback input is NOT an authentication proof.

    Uses a persistent inbox, one SQLite connection per callback (SDK threads may
    differ). Exact source allowlist is required. No dispatch, replies, or logging.
    Retries deduplicate by platform message ID, not delivery event ID. Rejected
    events raise a constant error with no payload/secret included.
    """
    def __init__(self, path, *, app_id, tenant_key, bot_open_id, allowed_sources, log=None):
        self.log = log   # optional StructuredLog (docs/structured-logging.md); None logs nothing
        if not isinstance(path, str) or not path or path == ':memory:':
            raise CommandError('persistent inbox path required')
        self.path = path
        self.verifier = _CallbackVerifier(app_id, tenant_key, bot_open_id)
        self.allowed = frozenset(allowed_sources)
        if (not self.allowed or any(type(s) is not Source or s.app_id != app_id
                or s.tenant_id != tenant_key or s.actor_id == bot_open_id for s in self.allowed)):
            raise CommandError('explicit matching human source allowlist required')

    def receive_sdk_event(self, data):
        """Internal SDK callback only. Do not route untrusted JSON here."""
        inbox = CommandInbox(self.path, verifier=self.verifier, allowed_sources=self.allowed)
        try:
            return inbox.receive(data)
        finally:
            inbox.close()

    def build_handler(self):
        """Register only message receive. Does not create/start a socket client."""
        try:
            if version('lark-oapi') != SDK_VERSION:
                raise ValueError()
            import lark_oapi as lark
        except Exception:
            raise CommandError('compatible official SDK required') from None

        def callback(event):
            try:
                raw = lark.JSON.marshal(event)
                if type(raw) is not str or len(raw.encode('utf-8')) > 131072:
                    raise ValueError()
                intent = self.receive_sdk_event(_json(raw))
            except Exception:
                if self.log is not None:
                    self.log.emit('event_rejected', level='warning', code='event_rejected')
                raise CommandError('SDK command event rejected') from None
            if self.log is not None:
                self.log.bind(intent.command_id).emit('event_accepted')

        return (lark.EventDispatcherHandler.builder('', '')
                .register_p2_im_message_receive_v1(callback).build())
