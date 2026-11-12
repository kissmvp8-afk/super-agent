"""One candidate per repository: new revisions, URL aliases, owner decisions, concurrency, old duplicates."""
import json
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from super_agent.knowledge import AccessContext, Scope
from super_agent.resource_catalog import ResourceCatalog, normalize_repository
from super_agent.resource_collector import ResourceCollector

ROOT = Path(__file__).resolve().parent.parent


def revision(number):
    return '%040x' % number


class Case(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.path = Path(self.temporary.name) / 'catalog.sqlite'
        self.scope = Scope('project', 'p')
        self.context = AccessContext('t', 'a', frozenset([self.scope]))
        self.catalog = self.open()
        self.count = 0

    def open(self):
        catalog = ResourceCatalog(self.path, decision_verifier=lambda *_: True)
        self.addCleanup(catalog.close)
        return catalog

    def propose(self, repository, catalog=None, **options):
        self.count += 1
        return (catalog or self.catalog).propose(self.context, self.scope, repository=repository,
                                                 revision=revision(self.count), summary='s', category='c', **options)

    def decide(self, item, decision):
        return self.catalog.decide(self.context, self.scope, item['id'], decision=decision,
                                   event_id='event-' + item['id'], evidence={})

    def rows(self, where='1=1', *arguments):
        return self.catalog.db.execute('SELECT id,state,payload FROM resource_candidates WHERE ' + where, arguments).fetchall()

    def legacy_insert(self, repository, number, state='pending'):
        payload = json.dumps(dict(repository=repository, revision=revision(number), summary='s', category='c',
                                  license_id='UNKNOWN', analysis_source='manual'), sort_keys=True)
        with self.catalog.db:
            self.catalog.db.execute('INSERT INTO resource_candidates VALUES (?,?,?,?,?,?)',
                                    ('%064x' % number, 't', 'project', 'p', payload, state))


class IdentityTests(Case):
    def test_aliases_of_one_repository_share_one_identity(self):
        for alias in ('Owner/Repo', 'owner/repo', 'https://github.com/Owner/Repo', 'http://github.com/owner/repo',
                      'https://www.github.com/owner/repo/', 'https://github.com/owner/repo.git',
                      'https://GitHub.com/OWNER/REPO.git/', 'git@github.com:owner/repo.git',
                      'ssh://git@github.com/owner/repo.git', 'github.com/owner/repo', 'www.github.com/Owner/Repo'):
            with self.subTest(alias=alias):
                self.assertEqual(normalize_repository(alias), 'owner/repo')

    def test_dots_and_dashes_in_names_survive(self):
        self.assertEqual(normalize_repository('https://github.com/Foo-Bar/baz.js.git'), 'foo-bar/baz.js')
        self.assertEqual(normalize_repository('owner/repo.github.io'), 'owner/repo.github.io')

    def test_what_is_not_one_github_repository_is_refused(self):
        for bad in ('', 'owner', 'owner/', '/repo', 'a/b/c', 'https://example.com/owner/repo',
                    'https://github.com/owner', 'https://github.com/owner/repo/tree/main', 'https://github.com/owner/repo?x=1',
                    'ftp://github.com/owner/repo', ' owner/repo', 'owner/repo\n', 'owner/re po', None, 5, ['owner/repo']):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                normalize_repository(bad)


class OneCandidatePerRepositoryTests(Case):
    def test_a_new_revision_of_a_pending_repository_adds_nothing(self):
        first = self.propose('owner/repo')
        again = self.propose('owner/repo')
        self.assertEqual((again['id'], again['revision'], again['state']), (first['id'], first['revision'], 'pending'))
        self.assertEqual(len(self.rows()), 1)

    def test_an_accepted_or_refused_repository_keeps_its_one_candidate_and_its_history(self):
        for decision, name in (('selected', 'owner/accepted'), ('rejected', 'owner/refused')):
            with self.subTest(decision=decision):
                first = self.propose(name)
                self.decide(first, decision)
                before = [tuple(row) for row in self.catalog.db.execute('SELECT * FROM resource_decisions ORDER BY event_id')]
                newer = self.propose(name)
                self.assertEqual((newer['id'], newer['state'], newer['revision']), (first['id'], decision, first['revision']))
                self.assertEqual(len(self.rows("instr(payload,?)>0", name)), 1)
                self.assertEqual([tuple(row) for row in self.catalog.db.execute('SELECT * FROM resource_decisions ORDER BY event_id')], before)
                self.assertEqual(self.catalog.search(self.context, self.scope, state='pending', query=name), [])

    def test_a_deferred_repository_may_get_a_new_candidate_for_a_new_revision(self):
        first = self.propose('owner/later')
        self.decide(first, 'deferred')
        newer = self.propose('owner/later')
        self.assertNotEqual(newer['id'], first['id'])
        self.assertEqual((newer['state'], self.catalog.get(self.context, self.scope, first['id'])['state']), ('pending', 'deferred'))
        self.assertEqual(self.propose('owner/later')['id'], newer['id'])   # and now it is pending again: held

    def test_the_same_proposal_twice_is_the_same_candidate(self):
        arguments = dict(repository='owner/repo', revision=revision(1), summary='s', category='c')
        self.assertEqual(self.catalog.propose(self.context, self.scope, **arguments)['id'],
                         self.catalog.propose(self.context, self.scope, **arguments)['id'])
        self.assertEqual(len(self.rows()), 1)

    def test_url_aliases_and_case_collapse_into_the_one_candidate(self):
        first = self.propose('owner/repo')
        for alias in ('Owner/Repo', 'https://github.com/owner/repo', 'https://github.com/Owner/Repo.git',
                      'git@github.com:owner/repo.git', 'www.github.com/owner/repo/'):
            with self.subTest(alias=alias):
                self.assertEqual(self.propose(alias)['id'], first['id'])
        self.assertEqual(len(self.rows()), 1)
        self.assertEqual(json.loads(self.rows()[0]['payload'])['repository'], 'owner/repo')

    def test_a_url_alias_is_stored_under_the_plain_name(self):
        item = self.propose('https://github.com/Owner/Repo.git')
        self.assertEqual(item['repository'], 'owner/repo')

    def test_different_repositories_do_not_affect_each_other(self):
        accepted = self.propose('owner/one')
        self.decide(accepted, 'selected')
        two, three = self.propose('owner/two'), self.propose('other/one')
        self.assertEqual({two['state'], three['state']}, {'pending'})
        self.assertEqual(len({accepted['id'], two['id'], three['id']}), 3)
        self.assertEqual(len(self.rows()), 3)

    def test_a_longer_name_is_not_taken_for_a_shorter_one(self):
        first = self.propose('owner/repo')
        self.assertNotEqual(self.propose('owner/repo-extra')['id'], first['id'])
        self.assertNotEqual(self.propose('owner/repo.js')['id'], first['id'])
        self.assertNotEqual(self.propose('xowner/repo')['id'], first['id'])

    def test_another_scope_or_tenant_keeps_its_own_candidate(self):
        first = self.propose('owner/repo')
        other_scope = Scope('project', 'q')
        other = AccessContext('t', 'a', frozenset([other_scope]))
        elsewhere = self.catalog.propose(other, other_scope, repository='owner/repo', revision=revision(9), summary='s', category='c')
        stranger = AccessContext('u', 'a', frozenset([self.scope]))
        theirs = self.catalog.propose(stranger, self.scope, repository='owner/repo', revision=revision(10), summary='s', category='c')
        self.assertEqual(len({first['id'], elsewhere['id'], theirs['id']}), 3)

    def test_invalid_input_is_still_refused_and_writes_nothing(self):
        for arguments in (dict(repository='a/b/c', revision=revision(1)), dict(repository='owner/repo', revision='abc'),
                          dict(repository='https://example.com/o/r', revision=revision(1))):
            with self.subTest(arguments=arguments), self.assertRaises(ValueError):
                self.catalog.propose(self.context, self.scope, summary='s', category='c', **arguments)
        self.assertEqual(self.rows(), [])


class CollectorTests(Case):
    def setUp(self):
        super().setUp()
        self.collector = ResourceCollector(self.catalog)

    def ingest(self, name, sha, repository_id=7):
        return self.collector.ingest(self.context, self.scope, category='x', summary='s',
                                     metadata={'id': repository_id, 'full_name': name, 'visibility': 'public'},
                                     commit={'sha': sha})

    def test_a_new_commit_of_a_collected_repository_is_not_a_second_candidate(self):
        first = self.ingest('Owner/Repo', revision(1))
        again = self.ingest('Owner/Repo', revision(2))
        renamed_case = self.ingest('owner/repo', revision(3))
        self.assertEqual({again['id'], renamed_case['id']}, {first['id']})
        self.assertEqual(again['revision'], revision(1))
        self.assertEqual(len(self.rows()), 1)

    def test_what_was_observed_is_still_recorded_and_the_same_observation_is_not_repeated(self):
        first = self.ingest('owner/repo', revision(1))
        self.ingest('owner/repo', revision(2))
        self.ingest('owner/repo', revision(2))
        seen = self.catalog.db.execute('SELECT candidate_id,evidence FROM resource_observations').fetchall()
        self.assertEqual([row['candidate_id'] for row in seen], [first['id']] * 2)
        self.assertEqual(sorted(json.loads(row['evidence'])['revision'] for row in seen), [revision(1), revision(2)])

    def test_a_decided_repository_is_not_requeued_by_collection(self):
        first = self.ingest('owner/repo', revision(1))
        self.decide(first, 'rejected')
        after = self.ingest('owner/repo', revision(2))
        self.assertEqual((after['id'], after['state']), (first['id'], 'rejected'))
        self.assertEqual(self.catalog.search(self.context, self.scope, state='pending'), [])

    def test_two_repositories_collected_together_stay_two_candidates(self):
        self.assertNotEqual(self.ingest('owner/one', revision(1), 1)['id'], self.ingest('owner/two', revision(1), 2)['id'])


class ConcurrencyTests(Case):
    def run_threads(self, repositories):
        failures, results = [], []
        barrier = threading.Barrier(len(repositories))

        def work(index, repository):
            catalog = ResourceCatalog(self.path)
            try:
                barrier.wait(10)
                results.append(catalog.propose(self.context, self.scope, repository=repository,
                                               revision=revision(100 + index), summary='s', category='c')['id'])
            except BaseException as error:   # reported below, with the thread's own error
                failures.append(repr(error))
            finally:
                catalog.close()
        threads = [threading.Thread(target=work, args=(index, repository)) for index, repository in enumerate(repositories)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual(failures, [])
        return results

    def test_concurrent_collectors_of_one_repository_create_one_candidate(self):
        names = ['owner/repo', 'Owner/Repo', 'https://github.com/owner/repo', 'github.com/owner/repo.git'] * 3
        results = self.run_threads(names)
        self.assertEqual(len(set(results)), 1)
        self.assertEqual(len(self.rows()), 1)

    def test_concurrent_collectors_of_different_repositories_each_get_theirs(self):
        results = self.run_threads(['owner/r%d' % index for index in range(8)])
        self.assertEqual(len(set(results)), 8)
        self.assertEqual(len(self.rows()), 8)

    def test_the_check_and_the_insert_cannot_be_split_by_another_writer(self):
        """Hold every writer right after it has looked: without the write lock both would insert."""
        gate = threading.Barrier(2)
        original = ResourceCatalog._existing

        def looked_then_wait(*arguments):
            found = original(*arguments)
            try:
                gate.wait(0.6)   # a second writer that could get here (no lock) would meet this one
            except threading.BrokenBarrierError:
                pass
            return found
        with mock.patch.object(ResourceCatalog, '_existing', looked_then_wait):
            results = self.run_threads(['owner/repo', 'owner/repo'])
        self.assertEqual(len(set(results)), 1)
        self.assertEqual(len(self.rows()), 1)

    def test_separate_processes_collecting_at_once_agree(self):
        program = ('import sys\nfrom super_agent.knowledge import AccessContext, Scope\n'
                   'from super_agent.resource_catalog import ResourceCatalog\n'
                   "scope=Scope('project','p');context=AccessContext('t','a',frozenset([scope]))\n"
                   'c=ResourceCatalog(sys.argv[1])\n'
                   "print(c.propose(context,scope,repository=sys.argv[2],revision='%040x'%int(sys.argv[3]),summary='s',category='c')['id'])\n")
        processes = [subprocess.Popen([sys.executable, '-c', program, str(self.path), name, str(index + 1)], cwd=ROOT,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                      env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'})
                     for index, name in enumerate(['owner/repo', 'OWNER/repo', 'https://github.com/owner/repo.git', 'owner/repo'])]
        outputs = [process.communicate(timeout=60) for process in processes]
        self.assertEqual([process.returncode for process in processes], [0] * 4, outputs)
        self.assertEqual(len({out.strip() for out, _ in outputs}), 1)
        self.assertEqual(len(self.rows()), 1)


class HistoricalDuplicateTests(Case):
    def setUp(self):
        super().setUp()
        # What the catalog held before duplicates were refused: several revisions of one repository.
        self.legacy_insert('owner/dup', 1)
        self.legacy_insert('owner/dup', 2)
        self.legacy_insert('owner/dup', 3, state='selected')
        self.legacy_insert('owner/solo', 4)

    def snapshot(self):
        return [tuple(row) for row in self.catalog.db.execute('SELECT * FROM resource_candidates ORDER BY id')]

    def test_the_report_lists_only_repositories_with_more_than_one_candidate(self):
        report = self.catalog.duplicate_repositories(self.context, self.scope)
        self.assertEqual(list(report), ['owner/dup'])
        self.assertEqual(sorted((item['state'], item['revision']) for item in report['owner/dup']),
                         [('pending', revision(1)), ('pending', revision(2)), ('selected', revision(3))])

    def test_the_report_changes_nothing(self):
        before = self.snapshot()
        self.catalog.duplicate_repositories(self.context, self.scope)
        self.assertEqual(self.snapshot(), before)

    def test_proposing_again_adds_to_neither_old_nor_new_duplicates(self):
        before = self.snapshot()
        newer = self.propose('owner/dup')
        self.assertEqual(newer['state'], 'pending' if newer['id'] in ('%064x' % 1, '%064x' % 2) else 'selected')
        self.assertEqual(self.snapshot(), before)

    def test_the_report_is_available_from_the_command_line_and_is_read_only(self):
        before = self.snapshot()
        self.catalog.close()
        done = subprocess.run([sys.executable, str(ROOT / 'tools/resource_catalog.py'), '--db', str(self.path),
                               '--tenant', 't', '--project', 'p', 'duplicates'], cwd=ROOT, text=True, capture_output=True,
                              env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'}, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(list(json.loads(done.stdout)), ['owner/dup'])
        self.catalog = self.open()
        self.assertEqual(self.snapshot(), before)


if __name__ == '__main__':
    unittest.main()
