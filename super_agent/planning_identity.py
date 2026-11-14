"""Offline identity-binding ledger with injected trusted authentication boundaries.

None of these dataclasses authenticate themselves. Production verifiers MUST
validate independently authenticated identity/admin and Lark callback evidence.
Never use a passthrough verifier, shared-token possession, names, or verified=True.
"""
from . import control_lock
from dataclasses import asdict, dataclass
import hashlib
import json
import re
from uuid import uuid4

from .command_inbox import Source
from .first_module import PlanningError, _text


@dataclass(frozen=True)
class DecisionEndpoint:
    hub_id: str
    channel_id: str
    tenant_id: str
    app_id: str

    def __post_init__(self):
        for value in asdict(self).values():
            _text(value,256,'decision endpoint')


@dataclass(frozen=True)
class VerifiedBinding:
    authority: str
    grant_id: str
    source_ref: str
    command_id: str
    decision_key: str
    task_id: str
    claim_id: str
    question_id: str
    revision: str
    owner: Source
    endpoint: DecisionEndpoint
    operator_open_id: str
    card: int
    message_ref: str


@dataclass(frozen=True)
class VerifiedAnswerEvidence:
    authority: str
    source_ref: str
    event_id: str
    binding_id: str
    binding_version: int
    endpoint: DecisionEndpoint
    task_id: str
    revision: str
    operator_open_id: str
    message_ref: str
    answer: dict


@dataclass(frozen=True)
class VerifiedRevocation:
    authority: str
    source_ref: str
    binding_id: str
    binding_version: int


def _digest(value):
    try:
        return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False,allow_nan=False).encode()).hexdigest()
    except (TypeError,ValueError,UnicodeEncodeError):
        raise PlanningError('invalid identity evidence encoding') from None


def _operator(value):
    if not isinstance(value,str) or not re.fullmatch(r'ou_[A-Za-z0-9_-]{1,250}',value):
        raise PlanningError('a verified Lark open_id is required; labels are not identity')


def _paused():
    from .first_module import PlanningClaimPaused
    return PlanningClaimPaused


class PlanningIdentityBridge:
    """Local model only. Three verifier methods form the trust boundary.

    verify_binding must authenticate the binding authority and independently
    establish both fully qualified identities, task/version and actual delivery.
    verify_answer must authenticate the Lark callback and correlate its card/ref,
    platform app/tenant, operator, content, and the authoritative hub answer.
    verify_revocation must authenticate authority for this exact binding.
    Constructor policy is trusted installation config, never request data.
    """
    def __init__(self, answers, *, verifier, decision_endpoint, authorities, decision_chat=None):
        if type(decision_endpoint) is not DecisionEndpoint:
            raise PlanningError('one explicit decision robot endpoint required')
        self.answers, self.gate, self.db = answers, answers.gate, answers.db
        self.verifier, self.endpoint = verifier, decision_endpoint
        # The installation's fixed decision chat. The RUN v3 answer entry must name it; without it no answer can be consumed.
        if decision_chat is not None:
            _text(decision_chat,256,'decision chat')
        self.decision_chat = decision_chat
        self.authorities = frozenset(authorities)
        if not self.authorities:
            raise PlanningError('explicit verifier authority allowlist required')
        for authority in self.authorities:
            _text(authority,256,'identity authority')
        self.gate._check_connections(require_shared=True)
        self.db.executescript('''
          CREATE TABLE IF NOT EXISTS planning_identity_bindings (
            id TEXT PRIMARY KEY, question_id TEXT NOT NULL, version INTEGER NOT NULL,
            grant_id TEXT NOT NULL UNIQUE, grant_digest TEXT NOT NULL,
            payload_json TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','revoked')),
            UNIQUE(question_id,version));
          CREATE TABLE IF NOT EXISTS planning_identity_events (
            hub_id TEXT NOT NULL, app_id TEXT NOT NULL, event_id TEXT NOT NULL,
            binding_id TEXT NOT NULL, digest TEXT NOT NULL,
            PRIMARY KEY(hub_id,app_id,event_id));
          CREATE TABLE IF NOT EXISTS planning_identity_audit (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT, binding_id TEXT NOT NULL,
            action TEXT NOT NULL, authority TEXT NOT NULL, source_ref TEXT NOT NULL,
            at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
        ''')

    def _verified(self, method, envelope, expected):
        try:
            result = getattr(self.verifier,method)(envelope)
        except Exception:
            raise PlanningError('identity evidence authentication failed') from None
        if type(result) is not expected:
            raise PlanningError('trusted typed identity evidence required')
        _text(result.authority,256,'identity authority')
        if result.authority not in self.authorities:
            raise PlanningError('trusted typed identity evidence required')
        _text(result.source_ref,1000,'identity evidence source')
        return result

    def establish(self, envelope, *, context):
        grant = self._verified('verify_binding',envelope,VerifiedBinding)
        if type(grant.owner) is not Source or type(grant.endpoint) is not DecisionEndpoint or grant.endpoint != self.endpoint:
            raise PlanningError('binding targets wrong decision robot')
        if grant.owner.app_id == grant.endpoint.app_id or grant.owner.tenant_id != grant.endpoint.tenant_id:
            raise PlanningError('requires distinct command and decision apps in same tenant')
        _operator(grant.operator_open_id)
        _operator(grant.owner.actor_id)
        _text(grant.grant_id,256,'binding grant')
        _text(grant.message_ref,500,'delivered message reference')
        if type(grant.card) is not int or not 1 <= grant.card <= 9007199254740991:
            raise PlanningError('invalid bound hub card')
        payload, digest = asdict(grant), _digest(asdict(grant))
        self.gate._check_connections(require_shared=True)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            request,spec,refs,fingerprint,question,ask = self.answers._question(grant.command_id,grant.decision_key,context)
            if (grant.owner != request.intent.source or grant.task_id != request.task_id or
                    grant.claim_id != request.claim_id or grant.question_id != question['id'] or
                    grant.revision != question['fingerprint'] or fingerprint != grant.revision):
                raise PlanningError('binding does not match current task and question revision')
            previous = self.db.execute('SELECT * FROM planning_identity_bindings WHERE grant_id=?',(grant.grant_id,)).fetchone()
            if previous:
                if previous['grant_digest'] != digest or previous['state'] != 'active':
                    raise PlanningError('binding grant conflict or revoked replay')
                return {'binding_id':previous['id'],'version':previous['version']}
            rows = self.db.execute('SELECT version,state FROM planning_identity_bindings WHERE question_id=?',(question['id'],)).fetchall()
            if any(row['state']=='active' for row in rows):
                raise PlanningError('question already has an active identity binding')
            for bound in self.db.execute('SELECT question_id,payload_json FROM planning_identity_bindings'):
                prior = json.loads(bound['payload_json'])
                if bound['question_id'] != question['id'] and prior['endpoint'] == payload['endpoint'] and (
                        prior['card'] == grant.card or prior['message_ref'] == grant.message_ref):
                    raise PlanningError('card or delivered message already bound to another question')
            if self.db.execute('SELECT 1 FROM planning_answers WHERE question_id=?',(question['id'],)).fetchone():
                raise PlanningError('answered question cannot acquire another binding')
            version = max((row['version'] for row in rows),default=0)+1
            binding_id = uuid4().hex
            self.db.execute('INSERT INTO planning_identity_bindings VALUES (?,?,?,?,?,?,?)',
                            (binding_id,question['id'],version,grant.grant_id,digest,json.dumps(payload,ensure_ascii=False),'active'))
            self._audit(binding_id,'established',grant)
            return {'binding_id':binding_id,'version':version}

    def _audit(self, binding_id, action, proof):
        self.db.execute('INSERT INTO planning_identity_audit(binding_id,action,authority,source_ref) VALUES (?,?,?,?)',
                        (binding_id,action,proof.authority,proof.source_ref))

    def revoke(self, envelope):
        proof = self._verified('verify_revocation',envelope,VerifiedRevocation)
        _text(proof.binding_id,256,'binding identity')
        self.gate._check_connections(require_shared=True)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row = self.db.execute('SELECT * FROM planning_identity_bindings WHERE id=?',(proof.binding_id,)).fetchone()
            if row is None or type(proof.binding_version) is not int or row['version'] != proof.binding_version:
                raise PlanningError('unknown binding revision')
            if json.loads(row['payload_json'])['endpoint'] != asdict(self.endpoint):
                raise PlanningError('binding belongs to another decision robot')
            if row['state']=='active':
                self.db.execute("UPDATE planning_identity_bindings SET state='revoked' WHERE id=?",(row['id'],))
                self._audit(row['id'],'revoked',proof)
            return {'binding_id':row['id'],'version':row['version'],'state':'revoked'}

    def accept(self, envelope, *, context):
        proof = self._verified('verify_answer',envelope,VerifiedAnswerEvidence)
        self.gate._check_connections(require_shared=True)
        with control_lock.shared(self.gate.intake.control_dir, refusal=_paused()):   # held until after the COMMIT below
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                return self._accept_verified_locked(proof, context=context)

    def _accept_verified_locked(self, proof, *, context):
        """Internal transaction join; proof must come from this bridge's verifier."""
        if not self.db.in_transaction or type(proof) is not VerifiedAnswerEvidence:
            raise PlanningError('verified answer requires an active transaction')
        if type(proof.endpoint) is not DecisionEndpoint or proof.endpoint != self.endpoint:
            raise PlanningError('answer came from wrong decision robot')
        _operator(proof.operator_open_id)
        _text(proof.binding_id,256,'binding identity')
        _text(proof.event_id,256,'platform event')
        digest = _digest(asdict(proof))
        row = self.db.execute('SELECT * FROM planning_identity_bindings WHERE id=?',(proof.binding_id,)).fetchone()
        if row is None or row['state']!='active' or type(proof.binding_version) is not int or proof.binding_version != row['version']:
            raise PlanningError('identity binding missing, revoked or stale')
        grant = json.loads(row['payload_json'])
        if (grant['endpoint'] != asdict(proof.endpoint) or grant['task_id'] != proof.task_id or
                grant['revision'] != proof.revision or grant['message_ref'] != proof.message_ref or
                grant['operator_open_id'] != proof.operator_open_id or type(proof.answer) is not dict or
                proof.answer.get('card') != grant['card'] or proof.answer.get('by') != proof.operator_open_id):
            raise PlanningError('answer evidence does not match exact bound identity/card/ref/revision')
        event = self.db.execute('SELECT * FROM planning_identity_events WHERE hub_id=? AND app_id=? AND event_id=?',
                                (self.endpoint.hub_id,self.endpoint.app_id,proof.event_id)).fetchone()
        if event and (event['binding_id'] != row['id'] or event['digest'] != digest):
            raise PlanningError('conflicting authenticated event replay')
        # RUN v3 (docs/planning-run-protocol-v3.md), inside this transaction and under the shared control lock that the transaction
        # owner holds until its COMMIT (super_agent/control_lock.py): a revocation is ordered entirely before this read or after the commit.
        self._require_answer_grant(grant)
        receipt = self.answers._accept_answer_locked(grant['command_id'],grant['decision_key'],proof.answer,
                                                    context=context,expected_actor=proof.operator_open_id,identity_binding_id=row['id'])
        if event is None:
            self.db.execute('INSERT INTO planning_identity_events VALUES (?,?,?,?,?)',
                            (self.endpoint.hub_id,self.endpoint.app_id,proof.event_id,row['id'],digest))
            self._audit(row['id'],'answer_consumed',proof)
        return receipt

    def _require_answer_grant(self, grant):
        """The id of the RUN v3 authorization that names this binding's card (command, key, digest of the stored question) for its
        operator in the installation's decision chat, or PlanningClaimPaused. Reads the control file and the stored question only. Must
        run under the shared control lock (the linearization point with revocations), held by the transaction owner until its COMMIT."""
        from .first_module import PlanningClaimPaused
        from .planning_card_digest import card_digest, stored_ask
        if not control_lock.holding(self.gate.intake.control_dir):
            raise PlanningError('answer consumption must hold the shared control lock until its commit')
        ask = stored_ask(self.db, grant['command_id'], grant['decision_key'])
        if ask is None:
            raise PlanningError('no stored question for this binding')
        authorization, entry = self.gate.intake.require_answer_grant(
            grant['command_id'], grant['decision_key'], card_sha256=card_digest(grant['command_id'], grant['decision_key'], ask))
        if (self.decision_chat is None
                or entry.operator != (self.endpoint.tenant_id, self.decision_chat, grant['operator_open_id'])):
            raise PlanningClaimPaused('规划答复已暂停：答复人不在授权范围内', reason='answer_not_authorized')
        return authorization.id


    def claim_resume(self, binding_id, binding_version, *, context):
        self.gate._check_connections(require_shared=True)
        with control_lock.shared(self.gate.intake.control_dir, refusal=_paused()):   # held until after the COMMIT below
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                return self._claim_resume_locked(binding_id, binding_version, context=context)

    def _claim_resume_locked(self, binding_id, binding_version, *, context):
        if not self.db.in_transaction:
            raise PlanningError('identity resume requires an active transaction')
        _text(binding_id,256,'binding identity')
        row = self.db.execute('SELECT * FROM planning_identity_bindings WHERE id=?',(binding_id,)).fetchone()
        if row is None or row['state']!='active' or type(binding_version) is not int or row['version']!=binding_version:
            raise PlanningError('identity binding missing, revoked or stale')
        grant = json.loads(row['payload_json'])
        if grant['endpoint'] != asdict(self.endpoint):
            raise PlanningError('binding belongs to another decision robot')
        self._require_answer_grant(grant)   # consuming the answer: same card, operator and chat, under the shared control lock
        return self.answers._claim_resume_locked(grant['command_id'],grant['decision_key'],context=context,
                                                   identity_binding_id=binding_id)
