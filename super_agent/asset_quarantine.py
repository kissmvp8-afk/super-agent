"""Offline attachment quarantine. No download, scanner, release or execution.

Verifier and byte stream are trusted in-process adapters, NOT an HTTP API.
Caller must supply bytes belonging to the authenticated platform attachment.
All accepted files remain quarantined; a digest/type hint is not malware safety.
"""
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import time
from uuid import uuid4

from .command_inbox import Source


class AssetError(ValueError):
    pass


def _id(value):
    if type(value) is not str or not value.strip() or len(value) > 256:
        raise AssetError('invalid attachment identity')
    value.encode('utf-8')
    return value


@dataclass(frozen=True)
class VerifiedAsset:
    source: Source
    request_id: str
    message_id: str
    attachment_key: str
    filename: str
    media_type: str


class AssetQuarantine:
    def __init__(self, root, *, verifier, allowed_sources, clock=time.time):
        self.root = Path(root)
        if not self.root.is_absolute() or self.root.is_symlink():
            raise AssetError('private absolute quarantine directory required')
        meta = self.root.stat()
        if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) & 0o077:
            raise AssetError('private quarantine directory required')
        self.allowed = frozenset(allowed_sources)
        if not self.allowed or any(type(s) is not Source for s in self.allowed):
            raise AssetError('exact source allowlist required')
        self.verifier, self.clock = verifier, clock
        path = self.root / 'assets.sqlite'
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            meta = os.fstat(fd)
            if not stat.S_ISREG(meta.st_mode) or meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) != 0o600:
                raise AssetError('private metadata file required')
        finally: os.close(fd)
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS requests (
          request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL,
          media_type TEXT NOT NULL, max_bytes INTEGER NOT NULL, expires REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS cancelled_requests (request_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS assets (
          asset_id TEXT PRIMARY KEY, event_identity TEXT UNIQUE NOT NULL,
          request_id TEXT NOT NULL, filename TEXT NOT NULL, media_type TEXT NOT NULL,
          size INTEGER NOT NULL, sha256 TEXT NOT NULL, state TEXT NOT NULL CHECK(state='quarantined'));
        ''')

    def close(self): self.db.close()

    @staticmethod
    def _source(source):
        if type(source) is not Source: raise AssetError('invalid source')
        return json.dumps([source.tenant_id,source.app_id,source.conversation_id,source.actor_id])

    def request(self, request_id, *, task_id, source, media_type, max_bytes, expires):
        """Trusted local registration of an already authorized existing task request."""
        _id(request_id); _id(task_id)
        if source not in self.allowed: raise AssetError('unauthorized source')
        if media_type not in {'image/png','image/jpeg','application/pdf'}:
            raise AssetError('unsupported attachment type')
        if type(max_bytes) is not int or not 1 <= max_bytes <= 20*1024*1024:
            raise AssetError('invalid attachment size cap')
        if type(expires) not in (int,float) or not self.clock() < expires <= self.clock()+86400:
            raise AssetError('invalid request expiry')
        values=(request_id,task_id,self._source(source),media_type,max_bytes,expires)
        with self.db:
            row=self.db.execute('SELECT * FROM requests WHERE request_id=?',(request_id,)).fetchone()
            if row is not None:
                if tuple(row)!=values: raise AssetError('request is immutable')
                return
            self.db.execute('INSERT INTO requests VALUES (?,?,?,?,?,?)',values)

    def cancel(self, request_id):
        """Trusted local cancellation; never delete stored assets or reopen requests."""
        _id(request_id)
        with self.db:
            if self.db.execute('SELECT 1 FROM requests WHERE request_id=?',(request_id,)).fetchone() is None:
                raise AssetError('unknown attachment request')
            self.db.execute('INSERT OR IGNORE INTO cancelled_requests VALUES (?)',(request_id,))

    def _active(self, request_id, expires):
        if self.clock() >= expires or self.db.execute(
                'SELECT 1 FROM cancelled_requests WHERE request_id=?',(request_id,)).fetchone():
            raise AssetError('attachment request expired or cancelled')

    def _verify_stored(self, record):
        path=self.root / (record['asset_id']+'.quarantine')
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
        try:
            meta=os.fstat(fd)
            if (not stat.S_ISREG(meta.st_mode) or meta.st_uid!=os.geteuid()
                    or stat.S_IMODE(meta.st_mode)!=0o600 or meta.st_size!=record['size']):
                raise AssetError('quarantine integrity check failed')
            digest=hashlib.sha256()
            with os.fdopen(fd,'rb',closefd=False) as stream:
                while block:=stream.read(65536): digest.update(block)
            if digest.hexdigest()!=record['sha256']: raise AssetError('quarantine digest mismatch')
        finally: os.close(fd)

    def receive(self, envelope, chunks, *, enabled=False):
        if enabled is not True: raise AssetError('attachment intake disabled')
        try: event=self.verifier.verify(envelope)
        except Exception: raise AssetError('attachment authentication failed') from None
        if type(event) is not VerifiedAsset or event.source not in self.allowed:
            raise AssetError('unauthorized attachment event')
        for v in (event.request_id,event.message_id,event.attachment_key,event.filename): _id(v)
        if '/' in event.filename or '\\' in event.filename or any(ord(c)<32 for c in event.filename):
            raise AssetError('unsafe display filename')
        row=self.db.execute('SELECT * FROM requests WHERE request_id=?',(event.request_id,)).fetchone()
        if (row is None or row['source']!=self._source(event.source)
                or row['media_type']!=event.media_type or self.clock()>=row['expires']):
            raise AssetError('attachment does not match an active request')
        self._active(event.request_id,row['expires'])
        identity=json.dumps([event.source.tenant_id,event.source.app_id,event.message_id,event.attachment_key])
        # Stream only after authentication, routing and expiry checks.
        digest=hashlib.sha256(); size=0; prefix=b''; asset_id=uuid4().hex
        path=self.root / (asset_id+'.quarantine')
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        try:
            with os.fdopen(fd,'wb') as stream:
                for chunk in chunks:
                    self._active(event.request_id,row['expires'])
                    if type(chunk) is not bytes: raise AssetError('binary chunks required')
                    size+=len(chunk)
                    if size>row['max_bytes']: raise AssetError('attachment exceeds size cap')
                    prefix=(prefix+chunk[:8])[:8]
                    digest.update(chunk); stream.write(chunk)
                stream.flush(); os.fsync(stream.fileno())
            magic={'image/png':b'\x89PNG\r\n\x1a\n','image/jpeg':b'\xff\xd8\xff','application/pdf':b'%PDF-'}
            if not size or not prefix.startswith(magic[event.media_type]):
                raise AssetError('attachment signature mismatch')
            directory_fd=os.open(self.root,os.O_RDONLY|os.O_DIRECTORY)
            try: os.fsync(directory_fd)
            finally: os.close(directory_fd)
            sha=digest.hexdigest()
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                self._active(event.request_id,row['expires'])
                old=self.db.execute('SELECT * FROM assets WHERE event_identity=?',(identity,)).fetchone()
                if old is not None:
                    if (old['request_id'],old['filename'],old['media_type'],old['size'],old['sha256']) != (event.request_id,event.filename,event.media_type,size,sha):
                        raise AssetError('attachment identity reused with changed content or destination')
                    self._verify_stored(old)
                    return dict(old)
                # Preserve the bytes if a commit result becomes uncertain. An
                # orphan remains quarantined, never auto-attached or executed.
                path=None
                self.db.execute('INSERT INTO assets VALUES (?,?,?,?,?,?,?,?)',(asset_id,identity,event.request_id,event.filename,event.media_type,size,sha,'quarantined'))
            # Retain only after a durable metadata commit. Never expose file paths.
            path=None
            return dict(self.db.execute('SELECT * FROM assets WHERE asset_id=?',(asset_id,)).fetchone())
        finally:
            if path is not None: path.unlink(missing_ok=True)


def member_upload(data_dir, params):
    """Local backend only. The desktop has authenticated the device and checked the live round."""
    import base64
    import re
    project, actor = params['project'], params['actor']
    if not re.fullmatch('[0-9a-f]{16}', project) or not re.fullmatch('[a-zA-Z0-9_-]{1,64}', actor):
        raise AssetError('invalid member')
    task = _id(params['request'])
    limit = 5 * 1024 * 1024
    data = base64.b64decode(params['data'], validate=True)
    if not data or len(data) > limit:
        raise AssetError('attachment exceeds size cap')
    source = Source(project, 'desktop-member', task, actor)
    root = Path(data_dir) / 'member-quarantine'
    root.mkdir(mode=0o700, exist_ok=True)
    identity = hashlib.sha256(json.dumps([actor, task, params['round']]).encode()).hexdigest()
    digest = hashlib.sha256(data).hexdigest()
    request_id = hashlib.sha256((project + identity + digest).encode()).hexdigest()
    event = VerifiedAsset(source, request_id, identity, digest, 'member-upload', params['mediaType'])

    class LocalVerifier:
        def verify(self, envelope):
            if envelope is not event:
                raise AssetError('invalid local event')
            return event

    vault = AssetQuarantine(root, verifier=LocalVerifier(), allowed_sources=[source])
    try:
        old = vault.db.execute('SELECT * FROM assets WHERE request_id=?', (request_id,)).fetchone()
        if old is not None:
            vault._verify_stored(old)
            if old['media_type'] != event.media_type:
                raise AssetError('attachment type changed')
            return {'id': old['asset_id'], 'size': old['size']}
        if vault.db.execute('SELECT count(*) FROM assets').fetchone()[0] >= 200:
            raise AssetError('quarantine full')
        vault.request(request_id, task_id=task, source=source, media_type=event.media_type,
                      max_bytes=limit, expires=time.time() + 60)
        row = vault.receive(event, [data], enabled=True)
        return {'id': row['asset_id'], 'size': row['size']}
    finally:
        vault.close()
