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
