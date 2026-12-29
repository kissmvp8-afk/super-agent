"""Trusted, local Athena ledger -> ResourceCatalog verifier. No sends or listeners.

Only construct with the protected production planning DB and installation binding.
A question id supplied by a client is a lookup, never authentication by itself.
"""
import hashlib
import json
from dataclasses import asdict

OPTIONS = ['入库', '拒绝', '稍后看']
DECISIONS = ('selected', 'rejected', 'deferred')


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def candidate_question(context, scope, candidate, analysis=None):
    """Render one item. Selection does NOT approve code execution or licensing."""
    payload = {k: v for k, v in candidate.items() if k != 'state'}
    contract = dict(tenant=context.tenant_id, actor=context.actor_id,
                    scope=asdict(scope), candidate=payload, analysis=analysis)
    text = ('资源候选：' + candidate['repository'] + '\n版本：' + candidate['revision'] +
            '\n用途：' + candidate['summary'][:250] + '\n分类：' + candidate['category'] +
            '\n许可证：' + candidate['license_id'] +
            '\n入库仅记录选择，不代表代码安全、许可兼容或允许执行。\nresource-choice:' + digest(contract))
    if analysis is not None:
        response = analysis['response']
        text += '\nGemini介绍（仅公共元数据分析，未经代码审计）：\n' + response[:1100]
        if len(response) > 1100:
            text += '\n[展示前1100字；完整分析已保存在资源库，需查看后再决定。]'
    if len(text)>2000:raise ValueError('bounded planning question required')
    result={'text': text, 'options': list(OPTIONS)}
    if analysis is not None and 'can_do' in analysis and 'advantages' in analysis:
        from super_agent.resource_card_presentation import concise_resource_text
        info={k:analysis[k] for k in ('can_do','advantages')}
        visible=concise_resource_text(**info)
        # Preserve the complete source/analysis contract in the background question.
        text = visible + '\nresource-choice:' + digest(contract)
        result={'text':text,'options':list(OPTIONS),'display_info':info}
    return result


def catalog_question(catalog, context, scope, candidate_id):
    candidate = catalog.get(context, scope, candidate_id)
    exists = catalog.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='resource_analysis_runs'").fetchone()
    analysis = None
    if exists:
        row = catalog.db.execute('SELECT status,result FROM resource_analysis_runs WHERE candidate_id=?', (candidate_id,)).fetchone()
        if row is None or row['status'] != 'completed':
            raise ValueError('completed resource analysis required')
        analysis = json.loads(row['result'])
        if not isinstance(analysis.get('response'), str):raise ValueError('analysis response missing')
    return candidate_question(context, scope, candidate, analysis)


# The fixed title of every planning ask, and therefore the header of the planning card body that
# PlanningCardDelivery builds (ask['title']). It is not the question text.
ASK_TITLE = '开发规划确认'


def production_ask(question_id, task_id, candidate_id, question):
    key = 'resource-review:' + candidate_id
    return {'title':ASK_TITLE,
        'text':f'任务：{task_id}\n事项：{key}\n原因：missing\n{question["text"]}\n已有依据：\n无已确认决定\n此处仅澄清规划，不批准执行。',
        'options':question['options'], 'key':'sa-planning-'+question_id,
        'about':'super-agent:planning:'+question_id}


class ResourceDecisionVerifier:
    def __init__(self, planning_db, *, owner_source, endpoint, operator_open_id,
                 catalog_actor_id, catalog_tenant_id=None):
        self.db = planning_db
        self.owner = asdict(owner_source)
        self.endpoint = dict(endpoint)
        self.operator = operator_open_id
        self.actor = catalog_actor_id
        self.tenant = catalog_tenant_id or owner_source.tenant_id
        self.catalog = None

    def attach_catalog(self, catalog):
        # The trusted composition root calls this once, never a request handler.
        if self.catalog is not None or catalog.verifier is not self:
            raise ValueError('one exact catalog required')
        self.catalog = catalog

    def __call__(self, context, scope, candidate_id, decision, event_id, evidence):
        if self.catalog is None or context.actor_id != self.actor or context.tenant_id != self.tenant:
            return False
        if type(evidence) is not dict or set(evidence) != {'question_id'}:
            return False
        self.db.execute('SAVEPOINT resource_evidence')
        try:
            return self._verify(context, scope, candidate_id, decision, event_id, evidence['question_id'])
        except (KeyError, TypeError, ValueError, LookupError):
            return False
        finally:
            self.db.execute('RELEASE SAVEPOINT resource_evidence')

    def _verify(self, context, scope, candidate_id, decision, event_id, question_id):
        if decision not in DECISIONS or not isinstance(question_id, str):
            return False
        candidate = self.catalog.get(context, scope, candidate_id)
        expected = catalog_question(self.catalog, context, scope, candidate_id)
        q = self.db.execute('SELECT * FROM planning_questions WHERE id=?', (question_id,)).fetchone()
        a = self.db.execute('SELECT * FROM planning_answers WHERE question_id=?', (question_id,)).fetchone()
        if q is None or a is None or a['status'] != 'decision_recorded' or a['task_id'] != q['task_id']:
            return False
        stored = json.loads(q['ask_json'])
        if stored != expected and stored != production_ask(question_id, q['task_id'], candidate_id, expected):
            return False
        answer = json.loads(a['answer_json'])
        choice = answer.get('choice')
        if (type(choice) is not int or choice != DECISIONS.index(decision) or
                answer.get('text') not in (None, '') or answer.get('options') != OPTIONS or
                answer.get('by') != self.operator or answer.get('card') != a['card']):
            return False
        rows = self.db.execute("SELECT * FROM planning_identity_bindings WHERE question_id=? AND state='active'", (question_id,)).fetchall()
        if len(rows) != 1:
            return False
        b = rows[0]
        g = json.loads(b['payload_json'])
        if (g['owner'] != self.owner or g['endpoint'] != self.endpoint or
                g['operator_open_id'] != self.operator or g['question_id'] != question_id or
                g['task_id'] != q['task_id'] or g['card'] != a['card'] or
                g['revision'] != q['fingerprint']):
            return False
        events = self.db.execute('SELECT * FROM planning_identity_events WHERE binding_id=?', (b['id'],)).fetchall()
        if len(events) != 1:
            return False
        e = events[0]
        return (e['event_id'] == event_id and e['app_id'] == self.endpoint['app_id'] and
                e['hub_id'] == self.endpoint['hub_id'] and self.db.execute(
                    "SELECT 1 FROM planning_identity_audit WHERE binding_id=? AND action='answer_consumed'",
                    (b['id'],)).fetchone() is not None)
