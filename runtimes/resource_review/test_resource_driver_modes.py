"""What each driver mode may touch, run through the real main() with its edges replaced.

Replaced: the protected-file reader, the configuration loader, the runtime
paths and the functions that would talk to the hub or platform. No SDK, hub,
network or real credential is involved, and the recovery mode must work without
the SDK being importable at all.
"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CANDIDATE = 'a' * 64

HARNESS = textwrap.dedent('''
    import json, sys
    from pathlib import Path
    from unittest import mock
    import resource_queue_card_review as driver
    from super_agent.athena_service import APP

    root, mode, retired = Path(sys.argv[1]), sys.argv[2], sys.argv[3] == 'retired'
    state = root / 'state'
    attempt = root / 'resource-reviews' / sys.argv[4]
    pair = dict(kind='user_confirmed_installation', platform_cross_app_user_id_verified=False,
                owner=dict(tenant_id='tenant', app_id='hermes', conversation_id='chat', actor_id='owner'),
                endpoint=dict(hub_id='hub', app_id=APP, tenant_id='tenant', channel_id='athena'),
                operator='ou_owner', chat='chat')
    touched, recovered, sdk = [], [], []

    def protected(path, **_):
        touched.append(Path(path).name)
        if Path(path).name == 'role-credentials.json':
            raise RuntimeError('credential access refused')
        return json.dumps(pair)

    arguments = ['driver', '--candidate', sys.argv[4]] + sys.argv[5:]
    if mode == 'resume':
        arguments.append('--resume-sent')
    elif mode == 'recover':
        arguments.append('--recover-commit')
    with mock.patch.object(driver, 'ROOT', root), mock.patch.object(driver, 'STATE', state), \\
         mock.patch.object(driver, 'load_config', return_value=dict(tenant_key='tenant', owner_open_id='ou_owner', chat_id='chat')), \\
         mock.patch.object(driver, 'protected', side_effect=protected), \\
         mock.patch.object(driver, 'recover_commit', side_effect=lambda *a, **k: recovered.append(1)), \\
         mock.patch.object(driver, 'load_sdk', side_effect=lambda: sdk.append(1)), \\
         mock.patch.object(sys, 'argv', arguments):
        outcome = 'returned'
        try:
            driver.main()
        except Exception as error:
            outcome = type(error).__name__ + ':' + str(error)
    print(json.dumps(dict(outcome=outcome, touched=touched, recovered=len(recovered),
                          sdk_loaded=len(sdk), sdk_in_modules='lark_oapi' in sys.modules,
                          attempt_created=attempt.exists())))
''')


class DriverModeTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / 'state').mkdir(mode=0o700)
        parent = self.root / 'resource-reviews'
        parent.mkdir(mode=0o700)
        self.attempt = parent / CANDIDATE

    def existing_attempt(self, *, retired=False):
        self.attempt.mkdir(mode=0o700)
        (self.attempt / 'authorization.json').write_text('{}')
        if retired:
            (self.attempt / 'retired.json').write_text('{}')

    def run_driver(self, mode, *extra, retired=False):
        done = subprocess.run([sys.executable, '-c', HARNESS, str(self.root), mode,
                               'retired' if retired else 'open', CANDIDATE, *extra],
                              cwd=ROOT, capture_output=True, text=True, timeout=60,
                              env={'PYTHONPATH': str(HERE) + ':' + str(ROOT), 'PATH': '/usr/bin:/bin',
                                   'PYTHONDONTWRITEBYTECODE': '1'})
        self.assertEqual(done.returncode, 0, done.stderr[-2000:])
        return json.loads(done.stdout.strip().splitlines()[-1])

    def test_recovery_reads_no_role_credential_and_loads_no_sdk(self):
        self.existing_attempt()
        result = self.run_driver('recover')
        self.assertEqual(result['outcome'], 'returned')
        self.assertEqual(result['recovered'], 1)
        self.assertNotIn('role-credentials.json', result['touched'])
        self.assertEqual((result['sdk_loaded'], result['sdk_in_modules']), (0, False))

    def test_recovery_of_a_retired_attempt_is_refused(self):
        self.existing_attempt(retired=True)
        result = self.run_driver('recover', retired=True)
        self.assertIn('attempt retired', result['outcome'])
        self.assertEqual((result['recovered'], result['sdk_loaded']), (0, 0))
        self.assertNotIn('role-credentials.json', result['touched'])

    def test_resume_of_a_retired_attempt_is_refused_before_credentials_or_sdk(self):
        self.existing_attempt(retired=True)
        result = self.run_driver('resume', retired=True)
        self.assertIn('attempt retired', result['outcome'])
        self.assertEqual((result['recovered'], result['sdk_loaded']), (0, 0))
        self.assertNotIn('role-credentials.json', result['touched'])

    def test_sending_needs_the_hub_database_before_anything_else_is_read(self):
        result = self.run_driver('send')
        self.assertIn('hub database required to send', result['outcome'])
        self.assertNotIn('role-credentials.json', result['touched'])
        self.assertEqual(result['sdk_loaded'], 0)

    def test_failed_precondition_does_not_consume_the_candidate_send(self):
        # Without a hub database the driver stops; the lifetime directory must not exist.
        self.run_driver('send')
        self.assertFalse(self.attempt.exists())


if __name__ == '__main__':
    unittest.main()
