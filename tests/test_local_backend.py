"""The desktop app's local channel and stdio backend (docs/desktop.md). Synthetic data in temporary directories only."""
import io
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from super_agent.command_inbox import CommandError, Source
from super_agent.local_backend import MAX_LINE, handle, serve
from super_agent.local_channel import (APP_ID, TENANT, LocalChannel, LocalChannelError, LocalEnvelope, LocalVerifier,
                                       project_key)

ROOT = Path(__file__).resolve().parents[1]


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.data = self.root / 'data'
        self.project = self.root / 'my-project'
        self.project.mkdir()
        self.other = self.root / 'other-project'
        self.other.mkdir()
        self.channel = LocalChannel(str(self.data))


class DataDirTests(unittest.TestCase):
    @unittest.skipUnless(os.name == 'posix', 'POSIX only')
    def test_a_symlinked_folder_above_the_data_dir_is_resolved(self):
        # macOS: /tmp, /var and the default TMPDIR are symlinks to /private/...; the locks refuse a symlink at any level.
        with tempfile.TemporaryDirectory() as tmp:
            real = Path(os.path.realpath(tmp)) / 'real'
            real.mkdir()
            link = Path(tmp) / 'link'
            link.symlink_to(real, target_is_directory=True)
            channel = LocalChannel(str(link / 'data'))
            self.assertEqual(channel.data_dir, real / 'data')
            self.assertFalse(any(p.is_symlink() for p in [channel.data_dir, *channel.data_dir.parents]))


class VerifierTests(Base):
    def test_only_an_envelope_issued_here_is_accepted_and_only_once(self):
        verifier = LocalVerifier()
        source = Source(TENANT, APP_ID, 'p-x', 'owner')
        envelope = verifier.issue(source, '做一个记账小程序')
        intent = verifier.verify(envelope)
        self.assertEqual((intent.source, intent.text), (source, '做一个记账小程序'))
        with self.assertRaises(CommandError):
            verifier.verify(envelope)   # consumed
        forged = LocalEnvelope(source, 'local-forged', '伪造的需求')
        for attempt in (forged, {'source': source, 'text': 'x', 'verified': True}, None, 'text'):
            with self.subTest(attempt=type(attempt).__name__), self.assertRaises(CommandError):
                verifier.verify(attempt)

    def test_a_forged_envelope_cannot_enter_the_inbox(self):
        from super_agent.command_inbox import CommandInbox
        source = self.channel.source(str(self.project))
        inbox = CommandInbox(self.channel.inbox_path, verifier=self.channel.verifier, allowed_sources=[source])
        self.addCleanup(inbox.close)
        with self.assertRaises(CommandError):
            inbox.receive(LocalEnvelope(source, 'local-forged', '伪造'))
        self.assertEqual(self.channel.requests(str(self.project)), [])


class ChannelTests(Base):
    def test_a_request_is_recorded_as_pending_and_listed_per_project(self):
        first = self.channel.submit(str(self.project), '帮我做一个记账小程序')
        self.channel.submit(str(self.project), '再加一个导出 Excel 的功能')
        self.channel.submit(str(self.other), '别的项目的需求')
        self.assertEqual((first['state'], first['plain']), ('pending', '已记下'))
        mine = self.channel.requests(str(self.project))
        self.assertEqual([r['text'] for r in mine], ['帮我做一个记账小程序', '再加一个导出 Excel 的功能'])
        self.assertEqual([r['text'] for r in self.channel.requests(str(self.other))], ['别的项目的需求'])
        self.assertEqual(project_key(str(self.project)), project_key(str(self.project) + '/./'))   # one key per folder

    def test_the_same_words_twice_are_two_requests(self):
        a = self.channel.submit(str(self.project), '同样的话')
        b = self.channel.submit(str(self.project), '同样的话')
        self.assertNotEqual(a['id'], b['id'])

    def test_suggestions_survive_restarts_and_are_scoped_to_card_position_project_and_owner(self):
        folder = str(self.project)
        picks = [{'index': 2, 'text': '同样的话'}, {'index': 0, 'text': '同样的话'}]
        first, second = self.channel.submit_suggestions(folder, 'card-a', picks)
        self.assertNotEqual(first['id'], second['id'])
        reopened = LocalChannel(str(self.data))
        self.assertEqual(reopened.submit_suggestions(folder, 'card-a', picks[::-1]), [second, first])
        other_card = reopened.submit_suggestions(folder, 'card-b', picks[:1])[0]
        other_project = reopened.submit_suggestions(str(self.other), 'card-a', picks[:1])[0]
        reopened.owner = 'another-owner'
        other_owner = reopened.submit_suggestions(folder, 'card-a', picks[:1])[0]
        self.assertEqual(len({item['id'] for item in [first, second, other_card, other_project, other_owner]}), 5)
        self.assertEqual(self.channel.requests(folder), [first, second, other_card])

    def test_conflict_in_later_suggestion_rolls_back_new_rows_and_allows_retry(self):
        folder = str(self.project)
        first = {'index': 0, 'text': '增加按月导出'}
        second = {'index': 1, 'text': '保留两位小数'}
        existing, = self.channel.submit_suggestions(folder, 'card', [second])
        with self.assertRaises(LocalChannelError):
            self.channel.submit_suggestions(folder, 'card', [first, {**second, 'text': '另一条需求'}])
        self.assertEqual(self.channel.requests(folder), [existing])
        added, replayed = self.channel.submit_suggestions(folder, 'card', [first, second])
        self.assertEqual(replayed, existing)
        self.assertEqual(self.channel.requests(folder), [existing, added])

    def test_request_get_finds_an_older_request_only_in_its_project_and_account(self):
        folder = str(self.project)
        first = self.channel.submit(folder, '保留我的原文\n')
        source = self.channel.source(folder)
        with sqlite3.connect(self.channel.inbox_path) as db:
            db.executemany(
                'INSERT INTO command_intents (command_id, message_id, tenant_id, app_id, conversation_id, actor_id, text, state) '
                "VALUES (?, ?, ?, ?, ?, ?, '更新的需求', 'pending')",
                ((str(i), str(i), source.tenant_id, source.app_id, source.conversation_id, source.actor_id) for i in range(10000)))

        def get(project):
            return handle(self.channel, {'id': 1, 'method': 'request.get', 'params': {'folder': project, 'request': first['id']}})

        # A neighborhood brief must still find the earliest pending request. The ordinary list remains recent.
        recent = handle(self.channel, {'id': 1, 'method': 'request.list', 'params': {'folder': folder}})['result']
        whole = handle(self.channel, {'id': 2, 'method': 'request.list', 'params': {'folder': folder, 'all': True}})['result']
        self.assertEqual(len(recent), 100)
        self.assertEqual((len(whole), whole[0]['id']), (10001, first['id']))
        self.assertEqual(get(folder)['result'], first)
        self.assertEqual(get(str(self.other))['error']['message'], '找不到这条需求')
        self.channel.owner = 'another-owner'
        self.assertEqual(get(folder)['error']['message'], '找不到这条需求')

    def test_floor_office_reads_saved_planner_and_current_module_assignments_in_one_list(self):
        from super_agent.local_work import WorkLedger
        from super_agent.outline_plans import OutlineLedger
        from tests.test_local_work import APPROVAL, OUTLINE

        folder = str(self.project)
        first = self.channel.submit(folder, '做一个小工具')['id']
        empty = self.channel.submit(folder, '再做另一个小工具')['id']
        plans = OutlineLedger(self.channel.data_dir / 'outlines.sqlite')
        self.addCleanup(plans.close)
        plans.add_version(first, OUTLINE, author='ai', provider='claude')
        plans.add_version(first, OUTLINE, author='user')
        work = WorkLedger(self.channel.data_dir / 'work.sqlite')
        self.addCleanup(work.close)
        work.start(first, APPROVAL, OUTLINE)
        with work.db:
            work.db.execute('UPDATE work_modules SET rescue_provider=? WHERE request_id=? AND idx=0', ('deepseek', first))

        def offices(**options):
            reply = handle(self.channel, {'id': 1, 'method': 'request.list', 'params': {'folder': folder, **options}})
            return {r['id']: r.get('office') for r in reply['result']}

        self.assertEqual(offices(), {first: None, empty: None})
        self.assertEqual(offices(office=True), {
            first: {'gate': 'claude', 'assignments': [['write', 'deepseek'], ['review', 'codex'], ['write', 'claude']]},
            empty: None,
        })

    def test_office_and_attention_read_the_same_modules_once_after_the_summary(self):
        from super_agent.local_work import WorkLedger
        from tests.test_local_work import APPROVAL, OUTLINE

        folder = str(self.project)
        active = self.channel.submit(folder, '有两件等我确认')['id']
        blank = self.channel.submit(folder, '还没开工')['id']
        other = self.channel.submit(str(self.other), '另一栋楼')['id']
        work = WorkLedger(self.channel.data_dir / 'work.sqlite')
        self.addCleanup(work.close)
        for request in (active, other):
            work.start(request, APPROVAL, OUTLINE)
        with work.db:
            work.db.execute("UPDATE work_modules SET state='failed', rescue_provider='deepseek' WHERE idx=0")
            work.db.execute("UPDATE work_modules SET state='accepting', rescue_review_provider='kimi' WHERE idx=1")
        original_init = WorkLedger.__init__
        queries = []

        def trace(ledger, file):
            original_init(ledger, file)
            ledger.db.set_trace_callback(queries.append)

        for office in (False, True):
            for details in (False, True):
                queries.clear()
                params = {'folder': folder, 'office': office, 'waiting_modules': details, 'all': True}
                with self.subTest(office=office, details=details), mock.patch.object(WorkLedger, '__init__', trace):
                    rows = handle(self.channel, {'id': 1, 'method': 'request.list', 'params': params})['result']
                    self.assertEqual([r['id'] for r in rows], [active, blank])
                    self.assertEqual(rows[0]['attention'], {'accepting': 1, 'failed': 1})
                    self.assertEqual(rows[1]['attention'], {'accepting': 0, 'failed': 0})
                    self.assertIsNone(rows[1]['work'])
                    self.assertNotIn('office', rows[1])
                    self.assertNotIn('waitingModules', rows[1])
                    self.assertEqual('office' in rows[0], office)
                    self.assertEqual('waitingModules' in rows[0], details)
                    if office:
                        self.assertEqual(rows[0]['office']['assignments'], [
                            ['write', 'deepseek'], ['review', 'codex'], ['write', 'claude'], ['review', 'kimi']])
                    if details:
                        self.assertEqual([(m['index'], m['state']) for m in rows[0]['waitingModules']], [(0, 'failed'), (1, 'accepting')])
                    reads = [q for q in queries if q.lstrip().upper().startswith('SELECT') and 'work_modules' in q]
                    self.assertLessEqual(len(reads), 2, 'one progress summary plus one module listing')

    def test_bad_input_is_refused_in_plain_words(self):
        cases = [(str(self.project), ''), (str(self.project), '   '), (str(self.project), 'x' * 20001), (str(self.project), None),
                 (str(self.root / 'gone'), '需求'), ('', '需求'), (None, '需求')]
        for folder, text in cases:
            with self.subTest(folder=folder, text=str(text)[:10]), self.assertRaises(LocalChannelError):
                self.channel.submit(folder, text)
        self.assertEqual(self.channel.requests(str(self.project)), [])

    def test_nothing_is_claimed_handed_off_or_written_to_control(self):
        self.channel.submit(str(self.project), '需求')
        status = self.channel.status()
        self.assertTrue(status['paused'])
        self.assertIn('同意开工后，AI 才会动手', status['plain'])
        self.assertEqual(status['state'], 'invalid')   # no control document: fail closed
        self.assertFalse(self.channel.control_dir.exists())
        self.assertEqual(sorted(p.name for p in self.data.iterdir()), ['command-inbox.sqlite'])
        with sqlite3.connect(self.channel.inbox_path) as db:
            self.assertEqual(db.execute('SELECT state, count(*) FROM command_intents GROUP BY state').fetchall(), [('pending', 1)])
            self.assertEqual(db.execute('SELECT count(*) FROM delivery_outbox').fetchone()[0], 0)

    def test_a_hold_document_is_reported_and_still_paused(self):
        sys.path.insert(0, str(ROOT / 'tests'))
        from run_control import HOLD, write_control
        self.channel.control_dir.mkdir(mode=0o700)
        write_control(self.channel.control_dir, HOLD)
        self.assertEqual((self.channel.status()['state'], self.channel.status()['paused']), ('hold', True))

    @unittest.skipUnless(os.name == 'posix', 'permission bits')
    def test_a_shared_or_linked_data_directory_is_refused(self):
        shared = self.root / 'shared'
        shared.mkdir(mode=0o755)
        os.chmod(shared, 0o755)
        with self.assertRaises(LocalChannelError):
            LocalChannel(str(shared))
        link = self.root / 'link'
        link.symlink_to(self.data)
        with self.assertRaises(LocalChannelError):
            LocalChannel(str(link))
        with self.assertRaises(LocalChannelError):
            LocalChannel('relative/data')


class ProtocolTests(Base):
    def run_lines(self, lines):
        out = io.StringIO()
        serve(self.channel, io.StringIO(''.join(line + '\n' for line in lines)), out)
        return [json.loads(line) for line in out.getvalue().splitlines()]

    def test_requests_and_replies(self):
        folder = str(self.project)
        replies = self.run_lines([
            json.dumps({'id': 1, 'method': 'hello'}),
            json.dumps({'id': 2, 'method': 'request.submit', 'params': {'folder': folder, 'text': '做一个网站'}}),
            json.dumps({'id': 3, 'method': 'request.list', 'params': {'folder': folder}}),
            json.dumps({'id': 4, 'method': 'status'}),
            json.dumps({'id': 5, 'method': 'request.submit', 'params': {'folder': folder, 'text': ''}}),
            json.dumps({'id': 6, 'method': 'planning.claim'}),
            'not json',
            json.dumps({'id': 'x', 'method': 'hello'}),
            '',
        ])
        self.assertEqual([r['id'] for r in replies], [1, 2, 3, 4, 5, 6, None, None])
        self.assertEqual(replies[1]['result']['state'], 'pending')
        self.assertEqual([r['text'] for r in replies[2]['result']], ['做一个网站'])
        self.assertTrue(replies[3]['result']['paused'])
        self.assertEqual(replies[4]['error']['message'], '请先写下你想做什么')
        self.assertEqual(replies[5]['error']['message'], '不支持的操作')

    def test_an_over_long_line_is_refused_and_the_next_one_still_works(self):
        replies = self.run_lines(['x' * (MAX_LINE + 10), json.dumps({'id': 7, 'method': 'hello'})])
        self.assertEqual((replies[0]['error']['message'], replies[1]['id']), ('内容太长了', 7))

    def test_an_oversized_desktop_frame_keeps_its_id_and_never_runs(self):
        prefix = '{"id":42,"method":"hello","params":{"text":"'
        suffix = '"}}'
        text = '🚲' * (MAX_LINE - len(prefix + suffix + '\n'))
        replies = self.run_lines([
            prefix + text + suffix, prefix + text + '多' + suffix,
            '{"params":{"id":42,"text":"' + text * 2 + '"}}',
            '{"id":43,"method":"hello"}',
        ])
        self.assertIn('result', replies[0])
        self.assertEqual(replies[1], {'id': 42, 'error': {'message': '内容太长了'}})
        self.assertEqual(replies[2], {'id': None, 'error': {'message': '内容太长了'}})
        self.assertIn('result', replies[3])
        self.assertEqual(replies[3]['id'], 43)

    def test_an_unexpected_error_shows_a_generic_message_and_no_details(self):
        with mock.patch.object(LocalChannel, 'requests', side_effect=RuntimeError('private detail')), \
                mock.patch('sys.stderr', new_callable=io.StringIO) as err:
            reply = handle(self.channel, {'id': 1, 'method': 'request.list', 'params': {'folder': str(self.project)}})
        self.assertNotIn('private detail', json.dumps(reply, ensure_ascii=False) + err.getvalue())
        self.assertIn('请重试', reply['error']['message'])

    def test_no_network_is_used(self):
        def refuse(*args, **kwargs):
            raise AssertionError('network used')
        with mock.patch.object(socket.socket, 'connect', refuse):
            self.run_lines([json.dumps({'id': 1, 'method': 'request.submit', 'params': {'folder': str(self.project), 'text': '需求'}}),
                            json.dumps({'id': 2, 'method': 'status'})])

    def test_the_real_process_speaks_json_lines_only_and_exits_when_stdin_closes(self):
        process = subprocess.run(
            [sys.executable, '-m', 'super_agent.local_backend', '--data-dir', str(self.root / 'proc-data')],
            input=json.dumps({'id': 1, 'method': 'request.submit', 'params': {'folder': str(self.project), 'text': '中文需求 ✓'}}) + '\n'
                  + json.dumps({'id': 2, 'method': 'request.list', 'params': {'folder': str(self.project)}}) + '\n',
            capture_output=True, text=True, encoding='utf-8', timeout=60, cwd=str(ROOT),
            env=dict(os.environ, PYTHONPATH=str(ROOT), PYTHONDONTWRITEBYTECODE='1'))
        self.assertEqual(process.returncode, 0, process.stderr)
        replies = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual([r['id'] for r in replies], [1, 2])
        self.assertEqual(replies[1]['result'][0]['text'], '中文需求 ✓')

    def test_a_relative_data_directory_is_a_startup_error(self):
        process = subprocess.run([sys.executable, '-m', 'super_agent.local_backend', '--data-dir', 'relative'], input='',
                                 capture_output=True, text=True, timeout=60, cwd=str(self.root),
                                 env=dict(os.environ, PYTHONPATH=str(ROOT)))
        self.assertEqual((process.returncode, process.stdout), (2, ''))

    def test_persistent_channel_reuses_connections_and_recovers_on_file_replacement(self):
        from super_agent.local_work import WorkLedger
        from super_agent.outline_plans import OutlineLedger

        folder = str(self.project)
        with LocalChannel(str(self.data), keep_open=True) as persistent:
            sub = handle(persistent, {'id': 1, 'method': 'request.submit', 'params': {'folder': folder, 'text': '第一条需求'}})
            rid = sub['result']['id']
            first = handle(persistent, {'id': 2, 'method': 'request.list', 'params': {'folder': folder, 'office': True, 'waiting_modules': True}})
            self.assertEqual([r['id'] for r in first['result']], [rid])
            inbox_conn_1 = persistent._read_inbox[2]
            outline_entry_1 = persistent._ledgers[(OutlineLedger, 'outlines.sqlite')]
            work_entry_1 = persistent._ledgers[(WorkLedger, 'work.sqlite')]
            second = handle(persistent, {'id': 3, 'method': 'request.list', 'params': {'folder': folder, 'office': True, 'waiting_modules': True}})
            self.assertEqual(second['result'], first['result'])
            self.assertIs(persistent._read_inbox[2], inbox_conn_1)
            self.assertIs(persistent._ledgers[(OutlineLedger, 'outlines.sqlite')][2], outline_entry_1[2])
            self.assertIs(persistent._ledgers[(WorkLedger, 'work.sqlite')][2], work_entry_1[2])
            # Replacing the underlying outlines.sqlite file with a new inode invalidates and reopens cleanly.
            outlines_path = self.data / 'outlines.sqlite'
            replacement = self.data / 'outlines-new.sqlite'
            fresh_ledger = OutlineLedger(replacement)
            fresh_ledger.close()
            os.replace(replacement, outlines_path)
            third = handle(persistent, {'id': 4, 'method': 'outline.state', 'params': {'folder': folder, 'request': rid}})
            self.assertIn('result', third)
            self.assertIsNot(persistent._ledgers[(OutlineLedger, 'outlines.sqlite')][2], outline_entry_1[2])
        self.assertIsNone(persistent._read_inbox)
        self.assertEqual(persistent._ledgers, {})


if __name__ == '__main__':
    unittest.main()
