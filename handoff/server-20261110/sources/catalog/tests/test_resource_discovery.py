from datetime import datetime,timezone
import unittest
from super_agent.resource_discovery import discover,closed_weeks
class DiscoveryTests(unittest.TestCase):
    def test_exact_metric_and_missing_not_zero(self):
        now=datetime(2026,11,9,tzinfo=timezone.utc);week=int(now.timestamp())-8*86400
        def fetch(path):
            if path.startswith('/search'):return {'total_count':5000,'incomplete_results':True,'items':[{'id':1,'full_name':'a/b','private':False},{'id':2,'full_name':'c/d','private':False}]}
            if '/c/d/' in path:raise OSError('unavailable')
            return [{'week':week,'total':3,'days':[0,1,2,0,0,0,0]}]
        r=discover(fetch=fetch,now=now);self.assertEqual(r['pool_size'],2);self.assertEqual(r['history_coverage'],1);self.assertEqual(r['top'][0]['stars_created'],3);self.assertEqual(len(r['top']),1);self.assertTrue(r['sources'][0]['incomplete_results'])
    def test_different_weeks_not_ranked_together(self):
        now=datetime(2026,11,9,tzinfo=timezone.utc);week=int(now.timestamp())-8*86400
        def fetch(path):
            if path.startswith('/search'):return {'items':[{'id':1,'full_name':'a/b','private':False},{'id':2,'full_name':'c/d','private':False}]}
            return [{'week':week if '/a/b/' in path else week-604800,'total':0,'days':[0]*7}]
        self.assertEqual(discover(fetch=fetch,now=now)['status'],'unavailable')
    def test_partial_and_malformed_weeks(self):
        with self.assertRaises(ValueError):closed_weeks([{'week':1,'total':4,'days':[0]*7}],999999)
        self.assertEqual(closed_weeks([{'week':100,'total':0,'days':[0]*7}],101),{})
    def test_no_auth_or_arbitrary_destination(self):
        from super_agent.resource_discovery import public_get
        with self.assertRaises(ValueError):public_get('https://evil.test')
