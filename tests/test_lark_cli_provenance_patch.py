"""Static offline patch checks, NOT CLI build or WebSocket authentication tests."""
import hashlib
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


class CLIProvenancePatchTests(unittest.TestCase):
    root=Path(__file__).resolve().parents[1]
    fixture=root/'tests/fixtures/lark_cli_v1_0_99/card_action.go'
    patch=root/'patches/lark-cli-v1.0.99-card-provenance.patch'

    def test_reviewed_source_fixture_hash(self):
        self.assertEqual(hashlib.sha256(self.fixture.read_bytes()).hexdigest(),
                         '0ad1c43607325674973f6ddd15e6f49b4648b4d31ce15a091b9090756a310178')

    def test_fixture_and_license_match_official_git_blobs(self):
        for path,expected in ((self.fixture,'678477c8213da6ef0dda536fbecb9ab2488f6eb1'),
                              (self.root/'docs/licenses/lark-cli-MIT.txt','2b8bbb5e9c46b1abc3a5ac68ee190baf046ba968')):
            data=path.read_bytes()
            self.assertEqual(hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest(),expected)

    @unittest.skipUnless(shutil.which('git'),'git required for offline patch applicability')
    def test_patch_applies_and_reverses_without_other_file_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            target=root/'events/im/card_action.go'
            target.parent.mkdir(parents=True)
            shutil.copyfile(self.fixture,target)
            for args in (['--check'],[],['--reverse','--check'],['--reverse']):
                result=subprocess.run(['git','apply',*args,str(self.patch)],cwd=root,capture_output=True,text=True)
                self.assertEqual(result.returncode,0,result.stderr)
                if args==[]:
                    patched=target.read_text()
                    self.assertIn('AppID:             raw.AppID,',patched)
                    self.assertIn('TenantKey:         raw.TenantKey,',patched)
                    self.assertIn('OperatorTenantKey: envelope.Event.Operator.TenantKey,',patched)
                    self.assertIn('OperatorID:  envelope.Event.Operator.OpenID,',patched)
                    self.assertIn('MessageID:   envelope.Event.Context.OpenMessageID,',patched)
            self.assertEqual(target.read_bytes(),self.fixture.read_bytes())
            self.assertEqual([p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()],['events/im/card_action.go'])

    def test_patch_does_not_add_raw_http_authentication_or_new_consumer(self):
        text=self.patch.read_text()
        added='\n'.join(line[1:] for line in text.splitlines() if line.startswith('+') and not line.startswith('+++'))
        self.assertNotIn('verified',added.lower())
        self.assertNotIn('NewClient',added)
        self.assertNotIn('WebSocket',added)
        self.assertNotIn('token',added.lower())
        self.assertEqual(text.count('--- a/'),1)

    def test_patch_scope_and_reviewed_bytes(self):
        added='\n'.join(line[1:] for line in self.patch.read_text().splitlines()
                        if line.startswith('+') and not line.startswith('+++'))
        self.assertNotIn('canonical ingress',added.lower())
        self.assertNotIn('canonical event ingress',added.lower())
        self.assertIn('possibly legacy-restored',added)
        self.assertEqual(hashlib.sha256(self.patch.read_bytes()).hexdigest(),
                         'cfea6d592e31083c0edd2dbc7bbb66e7657df503276fec7572ee7126e9f3d71f')
