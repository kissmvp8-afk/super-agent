"""Offline workbench adapter for the original agent-autoloop ask/answer protocol.

Does not replace plugins/feishu/channel.ts, handle raw callbacks, send messages,
claim runs, or execute approved work. Callers must provide authenticated upstream
worker context; this ledger is NOT an authentication boundary.
"""
from __future__ import annotations

import hashlib
import json
from typing import Mapping
from uuid import uuid4

from .workflow import Workflow, WorkflowError, _now, _text

OPTIONS = ("批准此版本", "暂不批准")


class PhoneApprovals:
    """One instance per thread, using the Workflow's database/transaction.

    A decision only approves the exact reviewed revision and displayed purpose.
    It never marks execution/deployment complete or bypasses permission policy.
    """
    def __init__(self, workflow: Workflow, *, answerers: tuple[str, ...]):
        if not answerers or isinstance(answerers, str):
            raise WorkflowError("explicit answerer allowlist required")
        self.answerers = frozenset(_text(x, "answerer", 500) for x in answerers)
        self.workflow = workflow
        self.db = workflow.db
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS phone_approvals(
          id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
          revision TEXT NOT NULL, purpose TEXT NOT NULL, title TEXT NOT NULL,
          text TEXT NOT NULL, about TEXT NOT NULL UNIQUE,
          state TEXT NOT NULL DEFAULT 'pending',
          card INTEGER UNIQUE, answer_digest TEXT, decided_by TEXT,
          created_at TEXT NOT NULL,
          UNIQUE(task_id,revision,purpose));
        ''')

    def prepare(self, task_id: str, purpose: str) -> dict:
        """Persist a request before returning an upstream result.ask entry.

        Caller must use an already claimed run and its run token to report this
        ask. Receipt/queue acceptance is not proof of card delivery or approval.
        No run token is stored here. Same task/revision/purpose is idempotent.
        """
        _text(purpose, "purpose", 2000)
        self.db.execute("BEGIN IMMEDIATE")
        try:
            task = self.workflow.task(task_id)
            if task["state"] != "review_passed":
                raise WorkflowError("only an independently reviewed revision may be requested")
            row = self.db.execute(
                "SELECT id,title,text,about,state FROM phone_approvals WHERE task_id=? AND revision=? AND purpose=?",
                (task_id, task["revision"], purpose)).fetchone()
            if row is None:
                request_id = uuid4().hex
                title = "工作台版本确认"
                text = f"任务：{task_id}\n版本：{task['revision']}\n申请事项：{purpose}\n确认只记录本次决定，不表示操作已经执行。"
                about = "super-agent:approval:" + request_id
                self.db.execute(
                    "INSERT INTO phone_approvals(id,task_id,revision,purpose,title,text,about,created_at) VALUES(?,?,?,?,?,?,?,?)",
                    (request_id, task_id, task["revision"], purpose, title, text, about, _now()))
                self.workflow._event(task_id, "phone_confirmation_requested", {"request": request_id, "revision": task["revision"]})
                row = (request_id, title, text, about, "pending")
            if row[4] != "pending":
                raise WorkflowError("request already decided; do not send another card")
            self.db.execute("COMMIT")
            return {"title": row[1], "text": row[2], "options": list(OPTIONS),
                    "key": "sa-approval-" + row[0], "about": row[3]}
        except BaseException:
            self.db.execute("ROLLBACK")
            raise

    def accept_answer(self, answer: Mapping) -> dict:
        """Consume ONE authenticated upstream job.context.answers item.

        Never call with browser/CLI callback JSON or user-provided JSON. The
        original hub validates channel credentials, answerer and message ref;
        this adapter additionally checks allowlist, exact request, and revision.
        Pending/open/decided summaries or mere delivery receipts are not answers.
        """
        if not isinstance(answer, Mapping):
            raise WorkflowError("expected authenticated context answer")
        required = {"card", "title", "options", "choice", "text", "about", "by", "at"}
        if not required <= answer.keys():
            raise WorkflowError("incomplete context answer")
        card, choice = answer["card"], answer["choice"]
        if type(card) is not int or not 1 <= card <= 9007199254740991:
            raise WorkflowError("invalid card id")
        if type(choice) is not int or choice not in (0, 1):
            raise WorkflowError("explicit button choice required")
        if not isinstance(answer["by"], str) or answer["by"] not in self.answerers:
            raise WorkflowError("answerer not allowed")
        _text(answer["about"], "about", 100)
        _text(answer["at"], "answer timestamp", 100)
        # Upstream context-answer permits null or any string, including empty
        # or whitespace. A valid button choice remains mandatory here; text
        # alone is a separate free-answer flow, never implicit approval.
        if answer["text"] is not None and (
                not isinstance(answer["text"], str) or len(answer["text"]) > 4000):
            raise WorkflowError("invalid answer text")
        # Only semantic decision fields participate: redelivery timestamp may differ.
        body = {k: answer[k] for k in ("card", "title", "options", "choice", "text", "about", "by")}
        digest = hashlib.sha256(json.dumps(body, ensure_ascii=False, sort_keys=True, allow_nan=False).encode()).hexdigest()
        self.db.execute("BEGIN IMMEDIATE")
        try:
            row = self.db.execute(
                "SELECT id,task_id,revision,title,state,answer_digest FROM phone_approvals WHERE about=?",
                (answer["about"],)).fetchone()
            if not row or answer["title"] != row[3] or answer["options"] != list(OPTIONS):
                raise WorkflowError("answer does not match exact requested card")
            request_id, task_id, revision, _, state, previous = row
            task = self.workflow.task(task_id)
            if task["revision"] != revision or task["state"] != "review_passed":
                raise WorkflowError("task changed; stale confirmation refused")
            if previous is not None:
                if digest != previous:
                    raise WorkflowError("conflicting decision or replay")
                self.db.execute("COMMIT")
                return {"request": request_id, "state": state, "duplicate": True, "execution_verified": False}
            state = "approved" if choice == 0 else "rejected"
            self.db.execute(
                "UPDATE phone_approvals SET state=?,card=?,answer_digest=?,decided_by=? WHERE id=?",
                (state, card, digest, answer["by"], request_id))
            self.workflow._event(task_id, "phone_confirmation_decided", {
                "request": request_id, "revision": revision, "state": state,
                "card": card, "by": answer["by"], "answer_sha256": digest})
            self.db.execute("COMMIT")
            return {"request": request_id, "state": state, "duplicate": False, "execution_verified": False}
        except BaseException:
            self.db.execute("ROLLBACK")
            raise
