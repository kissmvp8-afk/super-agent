"""Exact production factory over real local kernel HTTP; synthetic external seams."""
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from super_agent.athena_active_runtime import ProductionActiveRuntime
from super_agent.first_module import PlanningError


class ProtectedRuntimeHTTPTests(unittest.TestCase):
    def test_source_target_aliases_rejected_before_any_schema_write(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);hub=root/'hub.db'
            db=sqlite3.connect(hub);db.execute('CREATE TABLE original(value TEXT)');db.commit();db.close()
            hub.chmod(0o600);before=hub.read_bytes()
            alias=root/'alias.db';alias.symlink_to(hub)
            hardlink=root/'hardlink.db';os.link(hub,hardlink)
            for target in (hub,alias,hardlink):
                with self.subTest(target=target), self.assertRaisesRegex(PlanningError,'target must be distinct'):
                    ProductionActiveRuntime.from_protected_hub(target,hub_db=hub,
                        read_authenticated_state=lambda:{},reuse_binding=object(),enabled=True)
                self.assertEqual(hub.read_bytes(),before)
            for source in ('inbox_path','intake_path'):
                with self.subTest(source=source), self.assertRaisesRegex(PlanningError,'target must be distinct'):
                    ProductionActiveRuntime.from_protected_hub(hub,hub_db=root/'unopened.db',
                        read_authenticated_state=lambda:{},reuse_binding=object(),enabled=True,**{source:hub})
                self.assertEqual(hub.read_bytes(),before)

    def test_installer_factory_requires_preflight_binding_before_path_reads(self):
        with self.assertRaisesRegex(PlanningError, 'explicit reuse binding'):
            ProductionActiveRuntime.from_protected_hub('unused', hub_db='/nonexistent/hub.db',
                read_authenticated_state=lambda: {}, enabled=True)

    @unittest.skipUnless(shutil.which('node') and shutil.which('git'), 'Node and git required')
    def test_actual_kernel_http_projection_and_runtime(self):
        version = subprocess.run(['node', '--version'], capture_output=True, text=True, check=True).stdout
        if int(version.strip().removeprefix('v').split('.')[0]) < 24:
            self.skipTest('Node 24+ required for pinned TypeScript and SQLite fixture')
        try:
            import lark_oapi
        except ImportError:
            self.skipTest('pinned lark-oapi SDK required for request serialization')
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            shutil.copytree(root / 'tests/fixtures/agent_autoloop_22312e1', target, dirs_exist_ok=True)
            patch = subprocess.run(['git', 'apply', str(root / 'patches/agent-autoloop-22312e1-answer-provenance.patch')],
                                   cwd=target, capture_output=True, text=True)
            self.assertEqual(patch.returncode, 0, patch.stderr)
            env = dict(os.environ, PYTHONPATH=os.pathsep.join([str(root), str(root / 'tests'), os.environ.get('PYTHONPATH', '')]))
            run = subprocess.run(['node', str(root / 'tests/protected_runtime_http.mjs'),
                                  str(target), sys.executable, str(root / 'tools/verify_protected_runtime.py')],
                                 env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(run.returncode, 0, run.stdout + '\n' + run.stderr)
            self.assertIn('PROTECTED_CARD_RUNTIME_REAL_HTTP_SYNTHETIC_END_TO_END_PASS', run.stdout)
            self.assertIn('GLOBAL_NEXT_CALLS=0', run.stdout)


if __name__ == '__main__':
    unittest.main()
