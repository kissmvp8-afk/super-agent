"""Pure event-shape filter; NOT SDK authentication or task authorization.

Call only after the official authenticated dispatcher. Output cannot authorize a
fetch: a trusted owner pairing and explicit task request must also be checked.
No network, credentials, downloads, model input, or message sending.
"""
from dataclasses import dataclass
import json
import re

class InvalidAttachment(ValueError):
    pass

@dataclass(frozen=True)
class Owner:
    app_id: str
    tenant_key: str
    open_id: str
    chat_id: str

@dataclass(frozen=True)
class AttachmentReference:
    owner: Owner
    event_id: str
    message_id: str
    resource_key: str
    resource_type: str
    display_name: str

_ID = re.compile(r'[A-Za-z0-9_-]{1,256}\Z')
def ident(value):
    if type(value) is not str or not _ID.fullmatch(value):
        raise InvalidAttachment('invalid identifier')
    return value

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result: raise InvalidAttachment('duplicate content key')
        result[key] = value
    return result

def extract_attachment(event, *, owner):
    """Reject foreign, group, text, forwarded/ambiguous and malformed events."""
    if type(owner) is not Owner: raise InvalidAttachment('owner pairing required')
    for value in (owner.app_id, owner.tenant_key, owner.open_id, owner.chat_id): ident(value)
    try:
        header, payload = event['header'], event['event']
        sender, message = payload['sender'], payload['message']
        if (event.get('schema') != '2.0' or header['event_type'] != 'im.message.receive_v1'
            or header['app_id'] != owner.app_id or header['tenant_key'] != owner.tenant_key
            or sender['tenant_key'] != owner.tenant_key or sender['sender_type'] != 'user'
            or sender['sender_id']['open_id'] != owner.open_id
            or message['chat_id'] != owner.chat_id or message['chat_type'] != 'p2p'):
            raise InvalidAttachment('source not allowed')
        kind = message['message_type']
        if kind not in ('image', 'file'): raise InvalidAttachment('unsupported message type')
        raw = message['content']
        if type(raw) is not str or len(raw.encode('utf-8')) > 8192:
            raise InvalidAttachment('invalid content size')
        content = json.loads(raw, object_pairs_hook=unique_object)
        if type(content) is not dict: raise InvalidAttachment('invalid content')
        allowed = {'image_key'} if kind == 'image' else {'file_key', 'file_name'}
        if set(content) != allowed: raise InvalidAttachment('ambiguous content')
        key = ident(content['image_key' if kind == 'image' else 'file_key'])
        if not key.startswith('img_' if kind == 'image' else 'file_'):
            raise InvalidAttachment('wrong resource type')
        name = 'image' if kind == 'image' else content['file_name']
        if type(name) is not str or not name or len(name.encode('utf-8')) > 512:
            raise InvalidAttachment('invalid display name')
        if any(ord(c) < 32 or ord(c) == 127 for c in name) or '/' in name or '\\' in name or name in ('.','..'):
            raise InvalidAttachment('unsafe display name')
        return AttachmentReference(owner, ident(header['event_id']), ident(message['message_id']), key, kind, name)
    except (KeyError, TypeError, UnicodeError, json.JSONDecodeError) as exc:
        raise InvalidAttachment('malformed attachment event') from exc
