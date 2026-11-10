import json, sqlite3, tempfile, unittest
from pathlib import Path
from dataclasses import asdict
from super_agent.knowledge import AccessContext, Scope
from super_agent.command_inbox import Source
from super_agent.resource_catalog import ResourceCatalog
from resource_decision_bridge import ResourceDecisionVerifier, candidate_question

class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.scope=Scope('project','super-agent')
        self.ctx=AccessContext('tenant','catalog-owner',frozenset([self.scope]))
        self.owner=Source('tenant','hermes','chat','owner')
        self.endpoint={'hub_id':'hub','app_id':'athena','tenant_id':'tenant','channel_id':'lark'}
        self.db=sqlite3.connect(':memory:');self.db.row_factory=sqlite3.Row;self.addCleanup(self.db.close)
        self.db.executescript('''
        CREATE TABLE planning_questions(id,task_id,ask_json,fingerprint);
        CREATE TABLE planning_answers(question_id,task_id,status,answer_json,card);
        CREATE TABLE planning_identity_bindings(id,question_id,state,payload_json);
        CREATE TABLE planning_identity_events(binding_id,app_id,hub_id,event_id);
        CREATE TABLE planning_identity_audit(binding_id,action);
        ''')
        self.v=ResourceDecisionVerifier(self.db,owner_source=self.owner,endpoint=self.endpoint,
            operator_open_id='ou_owner',catalog_actor_id=self.ctx.actor_id)
        self.c=ResourceCatalog(Path(self.tmp.name)/'catalog.sqlite',decision_verifier=self.v)
        self.addCleanup(self.c.close);self.v.attach_catalog(self.c)
        self.candidate=self.c.propose(self.ctx,self.scope,repository='owner/repo',revision='a'*40,
            summary='合成候选',category='test')
    def proof(self,choice=0):
        ask=candidate_question(self.ctx,self.scope,self.candidate)
        self.db.execute('INSERT INTO planning_questions VALUES (?,?,?,?)',('q','task',json.dumps(ask),'rev'))
        answer={'choice':choice,'text':None,'options':ask['options'],'by':'ou_owner','card':8}
        self.db.execute('INSERT INTO planning_answers VALUES (?,?,?,?,?)',('q','task','decision_recorded',json.dumps(answer),8))
        g=dict(owner=asdict(self.owner),endpoint=self.endpoint,operator_open_id='ou_owner',question_id='q',task_id='task',card=8,revision='rev')
        self.db.execute('INSERT INTO planning_identity_bindings VALUES (?,?,?,?)',('b','q','active',json.dumps(g)))
        self.db.execute('INSERT INTO planning_identity_events VALUES (?,?,?,?)',('b','athena','hub','e'))
        self.db.execute('INSERT INTO planning_identity_audit VALUES (?,?)',('b','answer_consumed'));self.db.commit()
    def decide(self,decision='selected',event='e'):
        return self.c.decide(self.ctx,self.scope,self.candidate['id'],decision=decision,event_id=event,evidence={'question_id':'q'})
    def test_select_and_replay(self):
        self.proof();a=self.decide();self.assertEqual(a['state'],'selected');self.assertEqual(a,self.decide())
    def test_no_authenticated_answer(self):
        with self.assertRaises(PermissionError):self.decide()
    def test_wrong_event_and_choice(self):
        self.proof()
        with self.assertRaises(PermissionError):self.decide(event='fake')
        with self.assertRaises(PermissionError):self.decide('rejected')
    def test_altered_candidate_not_same_decision(self):
        self.proof();self.db.execute("UPDATE planning_questions SET ask_json=?",(json.dumps({'text':'是否继续测试','options':['继续','停止']}),))
        with self.assertRaises(PermissionError):self.decide()
    def test_revoked_binding(self):
        self.proof();self.db.execute("UPDATE planning_identity_bindings SET state='revoked'")
        with self.assertRaises(PermissionError):self.decide()
    def test_deferred(self):
        self.proof(2);self.assertEqual(self.decide('deferred')['state'],'deferred')
    def test_rejected(self):
        self.proof(1);self.assertEqual(self.decide('rejected')['state'],'rejected')
    def test_real_planning_question_shape(self):
        from resource_decision_bridge import production_ask
        self.proof()
        ask=candidate_question(self.ctx,self.scope,self.candidate)
        self.db.execute('UPDATE planning_questions SET ask_json=?',(json.dumps(production_ask('q','task',self.candidate['id'],ask)),))
        self.assertEqual(self.decide()['state'],'selected')
    def test_analysis_change_invalidates_card(self):
        self.c.db.execute('CREATE TABLE resource_analysis_runs(candidate_id,status,result)')
        self.c.db.execute('INSERT INTO resource_analysis_runs VALUES (?,?,?)',(self.candidate['id'],'completed',json.dumps({'response':'Gemini介绍'})))
        self.c.db.commit();self.proof()
        with self.assertRaises(PermissionError):self.decide()
    def test_explicit_local_namespace_mapping(self):
        self.ctx=AccessContext('owner-local','catalog-owner',frozenset([self.scope]))
        self.v.tenant='owner-local'
        self.candidate=self.c.propose(self.ctx,self.scope,repository='owner/repo',revision='a'*40,summary='合成候选',category='test')
        self.proof();self.assertEqual(self.decide()['state'],'selected')
    def test_other_actor(self):
        self.proof();self.ctx=AccessContext('tenant','stranger',frozenset([self.scope]))
        with self.assertRaises(PermissionError):self.decide()

if __name__=='__main__':unittest.main()
