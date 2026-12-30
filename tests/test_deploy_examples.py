"""The example unit stays an example, with the paths and the HOME note it needs.

The draft runbook checks below read the document. They do not run it.
"""
import configparser
from pathlib import Path
import unittest

DEPLOY = Path(__file__).resolve().parents[1] / 'deploy'
RUNBOOK = Path(__file__).resolve().parents[1] / 'docs/release/deploy-runbook-draft.md'


class ResourceReviewUnitTests(unittest.TestCase):
    def setUp(self):
        self.text = (DEPLOY / 'athena-resource-review.service').read_text(encoding='utf-8')
        self.unit = configparser.ConfigParser(strict=False, interpolation=None)
        self.unit.optionxform = str
        self.unit.read_string(self.text)

    def environment(self):
        values = {}
        for line in self.text.splitlines():
            if line.startswith('Environment='):
                name, _, value = line[len('Environment='):].partition('=')
                values[name] = value
        return values

    def test_python_path_has_the_release_root_and_the_queue_modules(self):
        release = self.unit['Service']['WorkingDirectory']
        self.assertEqual(self.environment()['PYTHONPATH'].split(':'), [release, release + '/runtimes/resource_review'])
        archived = DEPLOY.parent / 'archive/server-prototypes/runtimes/resource_review/resource_review_supervisor.py'
        self.assertTrue(archived.is_file())
        self.assertIn('runtimes/resource_review/resource_review_supervisor.py', self.unit['Service']['ExecStart'])

    def test_home_matches_the_user_and_the_requirement_is_explained(self):
        self.assertEqual((self.unit['Service']['User'], self.environment()['HOME']), ('root', '/root'))
        for phrase in ('agy keeps its login and settings', 'home_missing', "for another user, use that user's home"):
            self.assertIn(phrase, ' '.join(self.text.split()).replace('# ', ''))
        note = (DEPLOY / 'README.md').read_text(encoding='utf-8')
        self.assertIn('It is not always `/root`', note)
        self.assertIn('--agy-timeout SECONDS', note)

    def test_it_is_still_only_an_example_with_the_same_confinement(self):
        self.assertTrue(self.text.startswith('# EXAMPLE ONLY.'))
        service = self.unit['Service']
        self.assertEqual((service['ProtectSystem'], self.unit['Unit']['After']), ('strict', 'athena-hub.service'))
        self.assertEqual(len(service['ReadWritePaths'].split()), 3)


class DeployRunbookDraftTests(unittest.TestCase):
    """Ordering and rollback rules in the draft. The document stays unexecuted."""

    def setUp(self):
        self.text = RUNBOOK.read_text(encoding='utf-8')

    def section(self, number):
        marker = '\n## %d.' % number
        start = self.text.index(marker)
        rest = self.text[start + 1:]
        nxt = rest.find('\n## ')
        return rest if nxt < 0 else rest[:nxt]

    def test_the_draft_warning_and_unconfirmed_target_stay(self):
        self.assertTrue(self.text.startswith('# Deployment runbook (DRAFT: written, never executed)'))
        self.assertIn('**Deployment target — awaiting user confirmation:**', self.text)
        self.assertIn('Until the user confirms this target, deployment\nremains blocked.', self.text)
        self.assertIn('**Hub boundary:**', self.text)
        self.assertIn('This is not a claim that existing services never access the hub database.', self.text)
        self.assertIn('does not authorize deployment', self.text)
        self.assertNotRegex(self.text, r'(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])')

    def test_g3_requires_the_completed_audit_record(self):
        gates = self.section(0)
        self.assertIn('Monday 2026-11-16 09:00', gates)
        self.assertIn('status=completed', gates)
        self.assertIn('finished_at', gates)
        self.assertIn('An `already_running` record is a skipped trigger, not completion evidence', gates)
        self.assertIn('A free lock alone is insufficient.', gates)
        self.assertIn('Recheck G3 immediately before entering the approved write-pause window.', gates)
        self.assertIn('`already_running` is not an audit file.', gates)

    def test_configuration_capture_is_separate_from_the_data_backup(self):
        prep = self.section(2)
        self.assertIn('## 2. Pre-window preparation: writer inventory and exact configuration baseline', self.text)
        self.assertIn('does **not** perform the application-data backup', prep)
        self.assertNotIn('backup_restore.py backup', prep)
        self.assertNotIn('backup_restore.py verify', prep)
        self.assertNotIn('before anything stops', self.text)
        self.assertIn('90-super-agent-release.conf', prep)
        self.assertIn('Do not use `systemctl edit`.', prep)
        self.assertIn('Do not blindly replace unrelated environment settings when changing `PYTHONPATH`.', prep)
        self.assertIn('HOLD is not a universal write lock.', prep)
        self.assertIn('do not stop hub', prep.lower())

    def test_the_data_backup_runs_only_after_writers_stop(self):
        window = self.section(4)
        self.assertIn('## 4. Approved write-pause window: stop, checkpoint, back up, switch, start', self.text)
        stop = window.index('Stop resource-review, then the Hermes listener, then planning.')
        backup = window.index('python3.12 tools/backup_restore.py backup')
        verify = window.index('python3.12 tools/backup_restore.py verify --set <new-backup-set>')
        switch = window.index('systemctl daemon-reload')
        release = window.index('Release the collection lock before starting any unit')
        unlock = window.index('flock --unlock 9')
        self.assertLess(stop, backup)
        self.assertLess(backup, verify)
        self.assertLess(verify, switch)
        self.assertLess(switch, release)
        self.assertLess(release, unlock)
        self.assertLess(unlock, window.index('Complete the section 5 checks'))
        self.assertIn('flock --exclusive --nonblock 9', window)
        self.assertIn('before any `systemctl start`', window)
        self.assertIn('still only a template, not the approved window-specific manifest', window)
        self.assertNotIn('it lists `hub.db`', window)
        self.assertNotIn('systemctl edit', window)

    def test_acceptance_is_not_an_unchanged_total_and_rollback_is_not_blanket(self):
        self.assertIn('### Pending-state acceptance without reading real commands', self.section(5))
        self.assertIn('an unchanged\ntotal is not proof that no command was claimed.', self.section(5))
        self.assertIn('Such an\nincrease is not, by itself, a rollback condition.', self.section(5))
        failure = self.section(6)
        self.assertIn('prohibited activity: any claim, delivery, recovery, or send', failure)
        self.assertIn('A change in a state total, by itself, is not a rollback trigger.', failure)
        self.assertNotIn('pending count', self.text)
        rollback = self.section(7)
        self.assertNotIn('systemctl revert', self.text)
        self.assertIn('remove **only that exact file**', rollback)
        self.assertIn('Leave all unrelated fragments, drop-ins, and directories untouched.', rollback)
        self.assertIn('Rollback is accepted only when original configuration file checksums', rollback)
        self.assertIn('Never restore `hub.db`.', rollback)
        self.assertIn('python3.12 tools/backup_restore.py restore --set <authorized-set> --target <new-empty-directory>', rollback)


if __name__ == '__main__':
    unittest.main()
