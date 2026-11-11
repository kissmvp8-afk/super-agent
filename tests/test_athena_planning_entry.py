import json,os,tempfile,threading,unittest
from pathlib import Path
from super_agent.athena_planning_entry import load_control,acquire,run
class EntryTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.config={'mode':'hold','consume_real_tasks':False,'send_questions':False,'listen_lark':False,'hub_url':'http://127.0.0.1:3350'}
        self.save()
    def save(self):
        p=self.root/'control.json';p.write_text(json.dumps(self.config));os.chmod(p,0o600)
    def tearDown(self):self.tmp.cleanup()
    def test_hold_only(self):
        self.assertEqual(load_control(self.root),self.config)
        for k in ('consume_real_tasks','send_questions','listen_lark'):
            self.config[k]=True;self.save()
            with self.assertRaises(ValueError):load_control(self.root)
            self.config[k]=False
    def test_duplicate_process_lock_refused_and_released(self):
        fd=acquire(self.root)
        try:
            with self.assertRaises(BlockingIOError):acquire(self.root)
        finally:os.close(fd)
        os.close(acquire(self.root))
    def test_stops_without_tasks_or_secrets(self):
        stop=threading.Event()
        def probe():stop.set();return True
        run(self.root,stop,probe=probe)
        status=json.loads((self.root/'status.json').read_text())
        self.assertTrue(status['hub_online']);self.assertFalse(status['consume_real_tasks']);self.assertFalse(status['send_questions'])
        os.close(acquire(self.root))
    def test_nonlocal_hub_and_unprotected_config_rejected(self):
        self.config['hub_url']='https://example.com';self.save()
        with self.assertRaises(ValueError):load_control(self.root)
        self.config['hub_url']='http://127.0.0.1:3350';self.save();os.chmod(self.root/'control.json',0o644)
        with self.assertRaises(ValueError):load_control(self.root)
    def test_config_edit_does_not_activate(self):
        stop=threading.Event()
        def probe():self.config['listen_lark']=True;self.save();return True
        with self.assertRaises(ValueError):run(self.root,stop,probe=probe,interval=0)
        os.close(acquire(self.root))
