"""End-to-end LOCAL simulation: no CLI agents, services, or customer data."""
from pathlib import Path
from uuid import uuid4
from .artifacts import ArtifactStore
from .executors import ExecutionAdapter, ExecutionRequest, ExecutionResult, FakeExecutor, Role, Outcome
from .routing import Route, Router
from .workflow import Workflow

def run_demo(directory):
    root=Path(directory);root.mkdir(parents=True,exist_ok=True)
    store=ArtifactStore(root/'artifacts',allowed_scopes=('demo',))
    router=Router([Route('build','developer','developer-example'),Route('review','reviewer','reviewer-example')])
    assert router.resolve('build').role=='developer'
    assert router.resolve('review').role=='reviewer'
    source='模拟需求：检查开发与审核交接\r\n'.encode()
    original=store.put('demo',source)
    w=Workflow(root/'workflow.sqlite3')
    try:
        task_id='demo-'+uuid4().hex
        w.create(task_id,store.get(original).decode())
        revision='a'*40 # Synthetic only; no real Git object.
        request=ExecutionRequest('build-1',Role.DEVELOPER,store.get(original))
        fake=FakeExecutor(ExecutionResult('build-1',Role.DEVELOPER,None,Outcome.PASS,raw_report=b'simulated build'))
        build=ExecutionAdapter(Role.DEVELOPER,'developer-example',fake).execute(request)
        if not build.passed or not build.simulated:raise RuntimeError('simulation build failed')
        w.submit_revision(task_id,revision)
        request=ExecutionRequest('review-1',Role.REVIEWER,b'check revision',revision)
        raw='模拟审核：通过\r\n'.encode()
        fake=FakeExecutor(ExecutionResult('review-1',Role.REVIEWER,revision,Outcome.PASS,raw_report=raw))
        review=ExecutionAdapter(Role.REVIEWER,'reviewer-example',fake).execute(request)
        if not review.passed or not review.simulated:raise RuntimeError('simulation review failed')
        receipt=w.review(task_id,revision,'pass',review.raw_report,'demo-review-1')
        return {'task':w.task(task_id),'receipt':receipt,'raw_review_preserved':w.reviews(task_id)[0]['report']==raw,'simulated':True,'real_execution':False}
    finally:w.close()
