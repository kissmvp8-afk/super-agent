"""Trusted SDK-only one-request attachment receiver. No public endpoint."""
from attachment_event import extract_attachment, InvalidAttachment
from receipt_audit import ReceiptAudit, attachment_reason, download_reason, utc
from super_agent.command_inbox import Source
from super_agent.asset_quarantine import AssetQuarantine, VerifiedAsset, AssetError


class ReceiptRejected(AssetError):
    def __init__(self, reason):
        self.reason = reason
        super().__init__(reason)


class _Capability:
    def __init__(self, event):
        self.event = event

    def verify(self, envelope):
        if envelope is not self:
            raise AssetError('invalid internal capability')
        return self.event


class TaskReceiver:
    def __init__(self, root, owner, download, *, clock, audit_sink=None):
        self.owner, self.download, self.clock = owner, download, clock
        self.source = Source(owner.tenant_key, owner.app_id, owner.chat_id, owner.open_id)
        self.q = AssetQuarantine(root, verifier=None, allowed_sources=[self.source], clock=clock)
        self.db = self.q.db
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS selected_asset_request (slot INTEGER PRIMARY KEY CHECK(slot=1), request_id TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS asset_receipt_bindings (message_ref TEXT PRIMARY KEY, request_ref TEXT);
        CREATE TABLE IF NOT EXISTS asset_download_attempt (message_id TEXT NOT NULL, resource_key TEXT NOT NULL, request_id TEXT UNIQUE NOT NULL, status TEXT NOT NULL, asset_id TEXT, PRIMARY KEY(message_id,resource_key));
        ''')
        self.audit = ReceiptAudit(self.db, clock=clock, sink=audit_sink)
        self.last_receipt = None

    def close(self):
        self.q.close()

    def _owned_request(self, request_id):
        row = self.db.execute('SELECT * FROM requests WHERE request_id=?', (request_id,)).fetchone()
        if row is None or row['source'] != self.q._source(self.source):
            raise ReceiptRejected('request_not_owned')
        return row

    def _active(self, request_id, expires):
        if self.db.execute('SELECT 1 FROM cancelled_requests WHERE request_id=?', (request_id,)).fetchone():
            raise ReceiptRejected('request_cancelled')
        if self.clock() >= expires:
            raise ReceiptRejected('request_expired')

    def select_trusted_request(self, request_id):
        """Trusted task-owner/controller only, never callable from file contents."""
        row = self._owned_request(request_id)
        self._active(request_id, row['expires'])
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            old = self.db.execute('SELECT request_id FROM selected_asset_request WHERE slot=1').fetchone()
            if old and old[0] != request_id:
                prior = self.db.execute('SELECT status FROM asset_download_attempt WHERE request_id=?', (old[0],)).fetchone()
                cancelled = self.db.execute('SELECT 1 FROM cancelled_requests WHERE request_id=?', (old[0],)).fetchone()
                if (prior and prior[0] != 'quarantined') or (not prior and not cancelled):
                    raise AssetError('prior request unresolved')
                self.db.execute('UPDATE selected_asset_request SET request_id=? WHERE slot=1', (request_id,))
            else:
                self.db.execute('INSERT OR IGNORE INTO selected_asset_request VALUES (1,?)', (request_id,))

    def request_status(self, request_id):
        """Read-only internal status, including expiry; no bytes or raw event IDs."""
        row = self._owned_request(request_id)
        assets = self.db.execute('SELECT * FROM assets WHERE request_id=?', (request_id,)).fetchall()
        attempt = self.db.execute('SELECT * FROM asset_download_attempt WHERE request_id=?', (request_id,)).fetchone()
        if len(assets) > 1:
            raise AssetError('ambiguous task attachment')
        if assets:
            self.q._verify_stored(assets[0])
            state, recovery = 'quarantined', 'read_verified_receipt'
        elif attempt:
            state, recovery = 'download_outcome_unresolved', 'reconcile_exact_attempt_without_redownload'
        elif self.db.execute('SELECT 1 FROM cancelled_requests WHERE request_id=?', (request_id,)).fetchone():
            state, recovery = 'request_cancelled', 'new_exact_authorization_required'
        elif self.clock() >= row['expires']:
            state, recovery = 'request_expired', 'retire_unattempted_request_then_new_exact_authorization'
        else:
            state, recovery = 'awaiting_attachment', None
        result = {'request_id': request_id, 'state': state,
                  'expires_at': utc(row['expires']), 'recovery': recovery,
                  'download_attempt_recorded': attempt is not None,
                  'quarantined_asset_recorded': bool(assets),
                  'malware_scanned': False, 'available_for_execution': False}
        if state == 'request_expired':
            result['notice'] = '素材接收请求已过期；本次请求没有下载尝试或入库记录。不会自动补抓旧消息或延长原授权。'
        elif state == 'download_outcome_unresolved':
            result['notice'] = '已记录下载尝试但没有已验证入库结果；必须先核对原尝试，不得自动重下或改绑。'
        return result

    def retire_expired_unattempted(self, request_id):
        """Explicit trusted recovery only. Preserve old request and all audit rows.

        This closes an expired, unused request, never renews it. A replacement
        still needs its own exact authorization and normal selection checks.
        """
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row = self._owned_request(request_id)
            if self.clock() < row['expires']:
                raise AssetError('only an expired unused request may be retired')
            if self.db.execute('SELECT 1 FROM asset_download_attempt WHERE request_id=?', (request_id,)).fetchone() or self.db.execute('SELECT 1 FROM assets WHERE request_id=?', (request_id,)).fetchone():
                raise AssetError('download or quarantine evidence must be reconciled')
            self.db.execute('INSERT OR IGNORE INTO cancelled_requests VALUES (?)', (request_id,))
        return self.request_status(request_id)

    def receive_authenticated_sdk(self, event, *, enabled=False, received_at=None):
        self.last_receipt = None
        context = {'event': event, 'stage': 'validation', 'request_id': None,
                   'expires': None, 'download_attempt_recorded': False, 'received_at': received_at}
        try:
            asset, duplicate = self._receive(event, enabled, context)
        except Exception as exc:
            if isinstance(exc, ReceiptRejected):
                reason = exc.reason
            elif context['stage'] in ('download', 'quarantine'):
                # Never include exception text: it can contain request URLs,
                # private filenames, platform resource keys or auth responses.
                reason = download_reason(exc)
                if context['request_id'] is not None:
                    row = self._owned_request(context['request_id'])
                    try:
                        self._active(context['request_id'], row['expires'])
                    except ReceiptRejected as inactive:
                        reason = inactive.reason
            elif isinstance(exc, InvalidAttachment):
                reason = attachment_reason(exc)
            else:
                reason = 'internal_error'
            self.last_receipt = self.audit.record(reason=reason, **context)
            raise
        self.last_receipt = self.audit.record(reason='duplicate_verified' if duplicate else 'accepted',
                          asset_id=asset['asset_id'], **context)
        return asset

    def _receive(self, event, enabled, context):
        if enabled is not True:
            raise ReceiptRejected('receiver_disabled')
        ref = extract_attachment(event, owner=self.owner)
        context['stage'] = 'request'
        selected = self.db.execute('SELECT request_id FROM selected_asset_request WHERE slot=1').fetchone()
        request_id = selected[0] if selected else None
        context['request_id'] = request_id
        # A rejected/late event must not silently become the input of the next
        # task after recovery. Persist only pseudonymous association, no keys.
        message_ref = self.audit.tag('message', ref.message_id)
        request_ref = self.audit.tag('request', request_id)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            prior_binding = self.db.execute('SELECT request_ref FROM asset_receipt_bindings WHERE message_ref=?', (message_ref,)).fetchone()
            if prior_binding and prior_binding[0] != request_ref:
                raise ReceiptRejected('event_bound_elsewhere')
            self.db.execute('INSERT OR IGNORE INTO asset_receipt_bindings VALUES (?,?)', (message_ref, request_ref))
        if not selected:
            raise ReceiptRejected('request_not_selected')
        row = self._owned_request(request_id)
        context['expires'] = row['expires']
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            old = self.db.execute('SELECT * FROM asset_download_attempt WHERE message_id=? AND resource_key=?', (ref.message_id, ref.resource_key)).fetchone()
            if old:
                if old['request_id'] != request_id or old['status'] != 'quarantined':
                    raise ReceiptRejected('prior_attempt_unresolved')
                asset = self.db.execute('SELECT * FROM assets WHERE asset_id=?', (old['asset_id'],)).fetchone()
                if asset is None or asset['request_id'] != request_id:
                    raise ReceiptRejected('missing_quarantine_record')
                try:
                    self.q._verify_stored(asset)
                except Exception:
                    raise ReceiptRejected('quarantine_integrity_failed') from None
                # This is a read of the same durable receipt, not a new intake.
                # It remains possible after expiry and never re-downloads.
                context['stage'] = 'complete'
                return dict(asset), True
            self._active(request_id, row['expires'])
            if ref.resource_type == 'image' and row['media_type'] not in ('image/png', 'image/jpeg'):
                raise ReceiptRejected('requested_type_mismatch')
            if self.db.execute('SELECT 1 FROM asset_download_attempt WHERE request_id=?', (request_id,)).fetchone():
                raise ReceiptRejected('request_already_used')
            self.db.execute("INSERT INTO asset_download_attempt VALUES (?,?,?,'attempted',NULL)", (ref.message_id, ref.resource_key, request_id))
        name = ref.display_name if ref.resource_type == 'file' else 'image.' + ('png' if row['media_type'] == 'image/png' else 'jpg')
        cap = _Capability(VerifiedAsset(self.source, request_id, ref.message_id, ref.resource_key, name, row['media_type']))
        self.q.verifier = cap
        chunks = None
        context['stage'] = 'download'
        context['download_attempt_recorded'] = True
        try:
            chunks = self.download(ref, max_bytes=row['max_bytes'])
            asset = self.q.receive(cap, chunks, enabled=True)
        finally:
            try:
                if hasattr(chunks, 'close'):
                    chunks.close()
            finally:
                self.q.verifier = None
        context['stage'] = 'quarantine'
        with self.db:
            self.db.execute("UPDATE asset_download_attempt SET status='quarantined',asset_id=? WHERE message_id=? AND resource_key=?", (asset['asset_id'], ref.message_id, ref.resource_key))
        context['stage'] = 'complete'
        return asset, False
