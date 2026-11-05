import unittest
from super_agent.routing import Route, Router, RoutingError
class RoutingTests(unittest.TestCase):
    def test_exact_event(self):
        r=Router([Route('code.simple','developer','operator-defined-profile')]);self.assertEqual(r.resolve('code.simple').role,'developer')
        with self.assertRaises(RoutingError):r.resolve('unknown')
    def test_overlap_fails_closed(self):
        r=Router([Route('code.simple','developer','a'),Route('code.simple','developer','b')])
        with self.assertRaises(RoutingError):r.resolve('code.simple')
    def test_bad_role(self):
        with self.assertRaises(RoutingError):Route('x','auto-publish','p')
    def test_load_strict_config(self):
        import json,tempfile
        from pathlib import Path
        from super_agent.routing import load_routes
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'routes.json'; p.write_text(json.dumps({'routes':[{'event_type':'develop.simple','role':'developer','profile':'dev-standard'}]}))
            self.assertEqual(load_routes(p).resolve('develop.simple').profile,'dev-standard')
            p.write_text(json.dumps({'routes':[{'event_type':'x','role':'developer','profile':'a'},{'event_type':'x','role':'developer','profile':'b'}]}))
            with self.assertRaises(RoutingError):load_routes(p)
            p.write_text(json.dumps({'routes':[],'extra':'secret'}))
            with self.assertRaises(RoutingError):load_routes(p)
    def test_duplicate_json_keys_rejected(self):
        import tempfile
        from pathlib import Path
        from super_agent.routing import load_routes
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'r.json';p.write_text('{"routes":[{"event_type":"x","role":"developer","profile":"a","profile":"b"}]}')
            with self.assertRaises(RoutingError):load_routes(p)
