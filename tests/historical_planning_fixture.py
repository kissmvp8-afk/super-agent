"""Synthetic historical states for downstream-only tests, NEVER a RUN protocol.

Only test modules import this file. All databases are temporary fixtures. These
helpers seed already-claimed historical records so answer/card/recovery tests can
continue independently of the deliberately closed intake gate. They do not test
or authorize a production claim, and do not patch the production guard.
"""
from super_agent.first_module import PlanningError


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
