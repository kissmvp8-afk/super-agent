"""Bounded resource response validation. Transport must disable redirects/retries.

Private in-process seam, not an authorization endpoint. Caller must independently
bind authenticated attachment to an active task before invoking any transport.
"""
from attachment_event import AttachmentReference, InvalidAttachment, ident

MAX_BYTES = 20 * 1024 * 1024

def resource_request(reference):
    if type(reference) is not AttachmentReference:
        raise InvalidAttachment('attachment reference required')
    message, key = ident(reference.message_id), ident(reference.resource_key)
    if reference.resource_type not in ('file','image'):
        raise InvalidAttachment('resource type not allowed')
    if not key.startswith('img_' if reference.resource_type == 'image' else 'file_'):
        raise InvalidAttachment('wrong resource type')
    return ('https://open.larksuite.com/open-apis/im/v1/messages/' + message + '/resources/' + key,
            {'type': reference.resource_type})

def bounded_response(response, *, expected_url, max_bytes):
    """requests-like streamed response. Always closes; never buffers full body."""
    try:
        if type(max_bytes) is not int or not 0 < max_bytes <= MAX_BYTES:
            raise InvalidAttachment('invalid byte cap')
        if response.status_code != 200 or response.url != expected_url or response.history:
            raise InvalidAttachment('resource response rejected')
        encoding = response.headers.get('Content-Encoding','identity').lower()
        if encoding not in ('','identity'): raise InvalidAttachment('compressed transfer rejected')
        length = response.headers.get('Content-Length')
        if length is not None and (not length.isascii() or not length.isdecimal() or int(length) > max_bytes):
            raise InvalidAttachment('invalid or excessive declared size')
        total = 0
        for chunk in response.iter_content(chunk_size=65536):
            if type(chunk) is not bytes: raise InvalidAttachment('invalid byte stream')
            total += len(chunk)
            if total > max_bytes: raise InvalidAttachment('resource exceeds byte cap')
            if chunk: yield chunk
        if total == 0 or (length is not None and total != int(length)):
            raise InvalidAttachment('truncated or empty resource')
    finally:
        response.close()
