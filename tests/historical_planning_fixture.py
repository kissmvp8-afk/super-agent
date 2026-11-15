"""Synthetic historical states for downstream-only tests, NEVER a RUN protocol.

Only test modules import this file. All databases are temporary fixtures. These
helpers seed already-claimed historical records so answer/card/recovery tests can
continue independently of the deliberately closed intake gate. They do not test
or authorize a production claim, and do not patch the production guard.
"""
from pathlib import Path
import threading

from super_agent.first_module import PlanningError, PlanningIntake

_CONTROL_LOCK = threading.Lock()


def historical_claim(intake, command_id, *, claim_id):
    with intake.db:
        intake.db.execute('BEGIN IMMEDIATE')
        row = intake._row(command_id)
        if row['state'] == 'planning_claimed':
            if row['claim_id'] != claim_id:
                raise PlanningError('fixture already has a different historical claim')
        else:
            intake.db.execute("UPDATE planning_intake SET state='planning_claimed',claim_id=? WHERE command_id=?",(claim_id,command_id))
            intake.db.execute('INSERT INTO planning_intake_audit(task_id,event) VALUES (?,?)',(row['task_id'],'planning_claimed'))
    return intake.get(command_id)


def historical_workbench(bench, envelope, *, claim_id):
    intent = bench.inbox.receive(envelope)
    state = bench.inbox.state(intent.command_id)
    if state == 'pending':
        bench.inbox.dispatch(intent.command_id, bench.intake, enabled=True)
    elif state != 'accepted':
        raise PlanningError('intake dispatch needs reconciliation; no resend')
    return historical_claim(bench.intake, intent.command_id, claim_id=claim_id)


def historical_control(root, sources):
    """A temporary RUN authorization for DOWNSTREAM stages only (question claim, resume claim, hub lease).

    It names one command that no test uses, so it can never permit a claim of a task; it only stands for "some RUN
    authorization is in force" while a test exercises what happens after a claim. Returns the intake keyword arguments."""
    from tests.run_control import authorize
    control = Path(root) / 'historical-control'
    with _CONTROL_LOCK:   # several threads and child processes of one test open the same temporary directory
        if not (control / 'control.json').exists():
            authorize(control, ['seeded-by-a-historical-claim'], list(sources))
    return {'control_dir': control, 'run_protocol': True}


def historical_intake(path, *, allowed_sources):
    """PlanningIntake whose control authorizes downstream stages only (see historical_control); claims stay refused."""
    sources = list(allowed_sources)
    return PlanningIntake(path, allowed_sources=sources, **historical_control(Path(path).parent, sources))


def historical_answer_control(intake, command_id, decision_key, operator, *, authorization_id='historical-answer'):
    """A temporary RUN v3 authorization for consuming the answer to ONE already-claimed, already-stored question.

    Turns the send and answer gates on for this test intake and names the question's digest for `operator` (tenant, chat, actor).
    A v3 document must list the command in command_ids, so unlike historical_control this one would also permit claiming that
    command; the tests that use it seed the claim historically and never call claim_for_planning for it."""
    from super_agent.planning_card_digest import card_digest, stored_ask
    from tests.run_control import answer_grant, authorize_v3
    ask = stored_ask(intake.db, command_id, decision_key)
    if ask is None:
        raise PlanningError('fixture question must be stored first')
    intake.send_protocol = intake.listen_protocol = True
    authorize_v3(intake.control_dir, [command_id], sorted(intake.allowed, key=repr), [],
                 [answer_grant(command_id, decision_key, card_digest(command_id, decision_key, ask), operator)],
                 ttl=3600, authorization_id=authorization_id)
