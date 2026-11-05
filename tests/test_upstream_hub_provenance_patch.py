"""Apply the isolated patch to exact, MIT-licensed upstream source fixtures."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class HubProvenancePatchTests(unittest.TestCase):
    root=Path(__file__).resolve().parents[1]
    fixture=root/'tests/fixtures/agent_autoloop_22312e1'
    patch=root/'patches/agent-autoloop-22312e1-answer-provenance.patch'

    def test_baseline_matches_pinned_official_git_blobs(self):
        manifest=json.loads((self.fixture/'SOURCE.json').read_text())
        self.assertEqual(manifest['commit'],'22312e16419fc9f542a58044cfbb76f4aec80623')
        for rel,expected in manifest['git_blob_sha1'].items():
            data=(self.fixture/rel).read_bytes()
            with self.subTest(path=rel):
                self.assertEqual(hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest(),expected)
                self.assertEqual(hashlib.sha256(data).hexdigest(),manifest['sha256'][rel])

    def apply(self,target):
        shutil.copytree(self.fixture,target,dirs_exist_ok=True)
        for args in (['--check'],[]):
            result=subprocess.run(['git','apply',*args,str(self.patch)],cwd=target,capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)

    @unittest.skipUnless(shutil.which('git'),'git required for offline patch test')
    def test_patch_is_reversible_without_baseline_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            target=Path(directory);self.apply(target)
            self.assertTrue((target/'kernel/answer-provenance.ts').is_file())
            result=subprocess.run(['git','apply','--reverse',str(self.patch)],cwd=target,capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertFalse((target/'kernel/answer-provenance.ts').exists())
            for p in self.fixture.rglob('*'):
                if p.is_file():self.assertEqual((target/p.relative_to(self.fixture)).read_bytes(),p.read_bytes())

    @unittest.skipUnless(shutil.which('git') and shutil.which('node'),'git and Node required for upstream SQLite tests')
    def test_actual_upstream_reducer_store_and_http_offline(self):
        version=subprocess.run(['node','--version'],capture_output=True,text=True,check=True).stdout.strip()
        if int(version.removeprefix('v').split('.')[0])<24:
            self.skipTest('Node 24+ required for pinned TypeScript and node:sqlite fixture')
        with tempfile.TemporaryDirectory() as directory:
            target=Path(directory);self.apply(target)
            result=subprocess.run(['node','--test',str(self.root/'tests/upstream_hub_answer_provenance.mjs')],
                                  env=dict(os.environ,PROVENANCE_FIXTURE=str(target)),capture_output=True,text=True,timeout=90)
            self.assertEqual(result.returncode,0,result.stdout+'\n'+result.stderr)
            self.assertIn('pass 13',result.stdout)

    def test_schema_defines_provenance_contract(self):
        try:
            from jsonschema import Draft202012Validator
        except ImportError:
            self.skipTest('jsonschema is optional for schema contract regression')
        with tempfile.TemporaryDirectory() as directory:
            target=Path(directory);self.apply(target)
            schema=json.loads((target/'protocol/schema.json').read_text())
            provenance=schema['$defs']['context-answer']['properties']['provenance']
            Draft202012Validator.check_schema(provenance)
            validator=Draft202012Validator(provenance)
            valid={'version':1,'kind':'channel_reported','card':1,'cardVersion':1,'about':'task',
                   'actor':'ou_owner','channel':'feishu','ref':'om_1','acceptedAt':'2026-11-05T00:00:00Z',
                   'platformEvidence':{'platform':'lark','eventId':'event','appId':'app',
                                       'tenantKey':'tenant','operatorTenantKey':'tenant'}}
            self.assertTrue(validator.is_valid(valid))
            for bad in ({},{**valid,'version':99},{**valid,'kind':'platform_verified'},
                        {**valid,'extra':'secret'},{**valid,'platformEvidence':{}},
                        {**valid,'platformEvidence':{**valid['platformEvidence'],'platform':'verified'}},
                        {k:v for k,v in valid.items() if k!='platformEvidence'}):
                self.assertFalse(validator.is_valid(bad),bad)
            legacy={k:v for k,v in valid.items() if k!='platformEvidence'}
            for role in ['channel_legacy','owner_credential','bearer_link','internal_unattributed']:
                candidate={**legacy,'kind':role}
                if role!='channel_legacy':candidate.update(channel=None,ref=None)
                self.assertTrue(validator.is_valid(candidate))
                wrong={**candidate,'channel':None if role=='channel_legacy' else 'feishu'}
                self.assertFalse(validator.is_valid(wrong))
                wrong={**candidate,'ref':None if role=='channel_legacy' else 'om_1'}
                self.assertFalse(validator.is_valid(wrong))
                self.assertFalse(validator.is_valid({**valid,'kind':role}))

            for whitespace in [' ', '\t\r\n', '\ufeff', '\u00a0', '\u3000']:
                for key in ['eventId','appId','tenantKey','operatorTenantKey']:
                    bad={**valid,'platformEvidence':{**valid['platformEvidence'],key:whitespace}}
                    self.assertFalse(validator.is_valid(bad))
            # Structural schema cannot compare tenant values or consult authorization state.
            mismatch={**valid,'platformEvidence':{**valid['platformEvidence'],'operatorTenantKey':'other'}}
            self.assertTrue(validator.is_valid(mismatch))
