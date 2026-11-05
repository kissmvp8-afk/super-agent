"""Durable review ledger; no network, model execution, or deployment.

This is a prototype ledger, not a security boundary or a replacement hub.
"""
from __future__ import annotations
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

_SHA = re.compile(r"^[0-9a-f]{40}$|^[0-9a-f]{64}$")

class WorkflowError(ValueError):
    pass

def _now():
    return datetime.now(timezone.utc).isoformat()

def _text(value, name, max_length=4096):
    if not isinstance(value, str) or not value.strip() or len(value) > max_length:
        raise WorkflowError(f"invalid {name}")
    return value

class Workflow:
    """One SQLite database per workspace. Callers must enforce access externally."""
    def __init__(self, path: str | Path):
        self.path = str(path)
        self.db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, objective TEXT NOT NULL,
          state TEXT NOT NULL, current_revision TEXT, review_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
          revision TEXT NOT NULL, ordinal INTEGER NOT NULL, outcome TEXT NOT NULL,
          report BLOB NOT NULL, report_sha256 TEXT NOT NULL, idempotency_key TEXT NOT NULL,
          created_at TEXT NOT NULL, UNIQUE(task_id,ordinal), UNIQUE(task_id,idempotency_key));
        CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
          kind TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        ''')
    def close(self): self.db.close()
    def _event(self, task_id, kind, body):
        self.db.execute("INSERT INTO events(task_id,kind,body,created_at) VALUES(?,?,?,?)",(task_id,kind,json.dumps(body,ensure_ascii=False,sort_keys=True),_now()))
    def create(self, task_id: str, objective: str):
        _text(task_id,"task id",128); _text(objective,"objective")
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                self.db.execute("INSERT INTO tasks(id,objective,state,created_at) VALUES(?,?,?,?)",(task_id,objective,"building",_now()))
                self._event(task_id,"created",{"objective":objective}); self.db.execute("COMMIT")
            except BaseException:
                self.db.execute("ROLLBACK"); raise
    def task(self, task_id):
        row=self.db.execute("SELECT id,objective,state,current_revision,review_count,created_at FROM tasks WHERE id=?",(task_id,)).fetchone()
        if row is None: raise WorkflowError("task not found")
        return dict(zip(("id","objective","state","revision","review_count","created_at"),row))
    def submit_revision(self, task_id: str, revision: str):
        if not isinstance(revision,str) or not _SHA.fullmatch(revision): raise WorkflowError("revision must be full 40- or 64-character lowercase hex")
        self.db.execute("BEGIN IMMEDIATE")
        try:
            task=self.task(task_id)
            if task["state"] not in ("building","needs_fix"): raise WorkflowError("task is not accepting revisions")
            if task["review_count"] >= 8: raise WorkflowError("review limit reached")
            if task["revision"] == revision: raise WorkflowError("revision already submitted")
            self.db.execute("UPDATE tasks SET state='awaiting_review',current_revision=? WHERE id=?",(revision,task_id))
            self._event(task_id,"revision_submitted",{"revision":revision});self.db.execute("COMMIT")
        except BaseException:
            self.db.execute("ROLLBACK");raise
    def review(self, task_id: str, revision: str, outcome: str, report: bytes, idempotency_key: str):
        _text(idempotency_key,"idempotency key",256)
        if outcome not in ("pass","changes_requested"): raise WorkflowError("invalid review outcome")
        if not isinstance(report,bytes) or not report or len(report)>2_000_000: raise WorkflowError("invalid report bytes")
        digest=hashlib.sha256(report).hexdigest()
        self.db.execute("BEGIN IMMEDIATE")
        try:
            old=self.db.execute("SELECT revision,outcome,report_sha256,ordinal FROM reviews WHERE task_id=? AND idempotency_key=?",(task_id,idempotency_key)).fetchone()
            if old:
                if old[:3] != (revision,outcome,digest): raise WorkflowError("idempotency key conflict")
                self.db.execute("COMMIT");return {"duplicate":True,"round":old[3]}
            task=self.task(task_id)
            if task["state"] != "awaiting_review" or task["revision"] != revision: raise WorkflowError("review does not match pending revision")
            n=task["review_count"]+1
            if n>8: raise WorkflowError("review limit reached")
            state="review_passed" if outcome=="pass" else ("awaiting_owner" if n==8 else "needs_fix")
            self.db.execute("INSERT INTO reviews(task_id,revision,ordinal,outcome,report,report_sha256,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?,?)",(task_id,revision,n,outcome,report,digest,idempotency_key,_now()))
            self.db.execute("UPDATE tasks SET state=?,review_count=? WHERE id=?",(state,n,task_id))
            self._event(task_id,"review_completed",{"revision":revision,"round":n,"outcome":outcome,"report_sha256":digest}); self.db.execute("COMMIT")
            return {"duplicate":False,"round":n,"state":state}
        except BaseException:
            self.db.execute("ROLLBACK");raise
    def reviews(self,task_id):
        self.task(task_id)
        return [{"round":r[0],"revision":r[1],"outcome":r[2],"report":r[3],"sha256":r[4]} for r in self.db.execute("SELECT ordinal,revision,outcome,report,report_sha256 FROM reviews WHERE task_id=? ORDER BY ordinal",(task_id,))]
