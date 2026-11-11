"""Protected temporary SQLite fixtures only; no production reads or network."""
from copy import deepcopy
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest

from super_agent.first_module import PlanningError
from super_agent.hub_card_evidence import ProtectedHubCardReads


class HubCardEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.path = self.root / 'hub.db'
        self.db = sqlite3.connect(self.path)
        os.chmod(self.path, 0o600)
        self.db.executescript('''CREATE TABLE projections(collection TEXT,key TEXT,data TEXT,PRIMARY KEY(collection,key));
            CREATE TABLE facts(seq INTEGER PRIMARY KEY,fact TEXT);
            CREATE TABLE projection_meta(id INTEGER PRIMARY KEY,seq INTEGER);
            INSERT INTO facts VALUES(1,'{}'); INSERT INTO projection_meta VALUES(1,1);''')
        self.raw = dict(id=1, version=1, kind='ask', state='open', rule='planner', title='Choice',
                        text='Select', options='["A","B"]', about='task:os', choice=None, answer=None, by=None,
                        run_id=2, lane='task', source='local')
        self.card = dict(self.raw, options=['A', 'B'], ref=None)
        for key in ('about', 'run_id', 'lane', 'source'):
            del self.card[key]
        self.put('cards', '1', self.raw)
        self.calls = 0
        self.reader = ProtectedHubCardReads(self.path, read_authenticated_state=self.state, enabled=True)

    def tearDown(self):
        self.db.close()
        self.temp.cleanup()

    def put(self, table, key, data):
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO projections VALUES(?,?,?)', (table, key, json.dumps(data)))

    def state(self):
        self.calls += 1
        return {'cards': [deepcopy(self.card)]}

    def advance(self):
        with self.db:
            self.db.execute("INSERT INTO facts SELECT MAX(seq)+1,'{}' FROM facts")
            self.db.execute('UPDATE projection_meta SET seq=seq+1')

    def test_complete_reads_preserve_database_and_return_copies(self):
        before = '\n'.join(self.db.iterdump())
        state = self.reader.read_state()
        proof = self.reader.read_card_proof(1)
        self.assertEqual(state, {'cards': [self.card]})
        self.assertEqual(proof, {'card': self.raw, 'deliveries': []})
        state['cards'][0]['options'].append('changed')
        proof['card']['about'] = 'changed'
        self.assertEqual(before, '\n'.join(self.db.iterdump()))
        self.assertEqual(self.calls, 1)

    def test_all_channel_deliveries_returned_including_zero_tries(self):
        for channel, tries in [('athena', 0), ('other', 1)]:
            self.put('deliveries', '1:' + channel, dict(card_id=1, channel=channel, tries=tries, ref=None))
        self.put('deliveries', '2:other', dict(card_id=2, channel='other', tries=0))
        self.reader.read_state()
        result = self.reader.read_card_proof(1)
        self.assertEqual({d['channel'] for d in result['deliveries']}, {'athena', 'other'})

    def test_partial_state_rejected_even_if_target_is_visible(self):
        self.put('cards', '2', dict(self.raw, id=2, title='Unrelated'))
        with self.assertRaises(PlanningError): self.reader.read_state()

    def test_terminal_history_need_not_be_in_open_state_view(self):
        self.put('cards', '2', dict(self.raw, id=2, state='done', version=3))
        self.reader.read_state()
        self.assertEqual(self.reader.read_card_proof(1)['card'], self.raw)

    def test_no_snapshot_or_second_proof_rejected(self):
        with self.assertRaises(PlanningError): self.reader.read_card_proof(1)
        self.reader.read_state(); self.reader.read_card_proof(1)
        with self.assertRaises(PlanningError): self.reader.read_card_proof(1)

    def test_state_change_during_http_read_is_rejected(self):
        def changed():
            self.advance()
            return self.state()
        self.reader.read_authenticated_state = changed
        with self.assertRaises(PlanningError): self.reader.read_state()
        with self.assertRaises(PlanningError): self.reader.read_card_proof(1)

    def test_change_between_state_and_proof_is_rejected(self):
        self.reader.read_state(); self.advance()
        with self.assertRaises(PlanningError): self.reader.read_card_proof(1)

    def test_incomplete_projection_rejected(self):
        with self.db:
            self.db.execute("INSERT INTO facts VALUES(2,'{}')")
        with self.assertRaises(PlanningError): self.reader.read_state()
        self.assertEqual(self.calls, 0)

    def test_invalid_delivery_cannot_hide_from_filtering(self):
        for value in ({}, {'card_id': True, 'channel': 'athena'}, {'card_id': 2, 'channel': 'athena'}):
            with self.subTest(value=value):
                self.put('deliveries', '1:athena', value)
                with self.assertRaises(PlanningError): self.reader.read_state()

    def test_mismatched_canonical_fields_rejected(self):
        for field, value in [('version', 2), ('options', ['B', 'A']), ('title', 'Different'), ('about', 'wrong')]:
            with self.subTest(field=field):
                original = deepcopy(self.card)
                self.card[field] = value
                with self.assertRaises(PlanningError): self.reader.read_state()
                self.card = original

    def test_duplicate_and_invalid_canonical_cards_rejected(self):
        for cards in ([self.card, self.card], [None], [dict(self.card, id=True)]):
            with self.subTest(cards=cards):
                self.reader.read_authenticated_state = lambda: {'cards': cards}
                with self.assertRaises(PlanningError): self.reader.read_state()

    def test_bounded_reads_reject_truncation(self):
        self.put('cards', '2', dict(self.raw, id=2, state='done'))
        self.reader.LIMIT = 1
        with self.assertRaises(PlanningError): self.reader.read_state()

    def test_disabled_and_replaced_database_rejected(self):
        self.reader.enabled = False
        with self.assertRaises(PlanningError): self.reader.read_state()
        self.reader.enabled = True
        replacement = self.root / 'new.db'
        replacement.write_bytes(self.path.read_bytes())
        os.chmod(replacement, 0o600); os.replace(replacement, self.path)
        with self.assertRaises(PlanningError): self.reader.read_state()

    def test_errors_are_redacted_and_no_cached_proof_survives(self):
        self.reader.read_state()
        self.reader.read_authenticated_state = lambda: (_ for _ in ()).throw(OSError('private details'))
        with self.assertRaisesRegex(PlanningError, '^complete same-version hub card state unavailable; no send$'):
            self.reader.read_state()
        with self.assertRaises(PlanningError): self.reader.read_card_proof(1)

    def test_unsafe_path_is_not_accepted(self):
        link = self.root / 'link.db'; link.symlink_to(self.path)
        with self.assertRaises(PlanningError):
            ProtectedHubCardReads(link, read_authenticated_state=self.state, enabled=True)


if __name__ == '__main__':
    unittest.main()
