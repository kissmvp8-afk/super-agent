import base64
import os
from pathlib import Path
import tempfile
import unittest

from super_agent.asset_quarantine import member_upload, AssetError


@unittest.skipUnless(hasattr(os, 'O_NOFOLLOW'), 'private POSIX quarantine')
class MemberUploads(unittest.TestCase):
    def test_isolation_and_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            params = dict(project='a' * 16, actor='member-1', request='task', round=0,
                          data=base64.b64encode(b'%PDF-1').decode(), mediaType='application/pdf')
            result = member_upload(folder, params)
            self.assertEqual(result, member_upload(folder, params))
            self.assertNotEqual(result, member_upload(folder, dict(params, actor='other')))
            root = Path(folder) / 'member-quarantine'
            item = root / (result['id'] + '.quarantine')
            self.assertEqual(0o600, item.stat().st_mode & 0o777)
            self.assertEqual(item.read_bytes(), b'%PDF-1')
            for payload in [b'not a PDF', b'%PDF-' + bytes(5 * 1024 * 1024)]:
                with self.assertRaises(AssetError):
                    member_upload(folder, dict(params, data=base64.b64encode(payload).decode()))
            self.assertEqual(len(list(root.glob('*.quarantine'))), 2)
